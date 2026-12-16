// S15-12b — download plumbing probe (NO app code involved).
//
// Purpose: the S15-12 public acceptance run ended 65 passed / 2 failed, both
// failures being the ZIP download checks (`Browser.downloadProgress` never left
// `inProgress`, and no file ever appeared in the CDP download directory). Before
// calling that a product defect, this probe asks the workstation the same
// question with a blob the page builds itself:
//
//   * is the browser's download FINALISATION observable at all here, and does it
//     depend on  (a) incognito vs a fresh normal profile, or
//     (b) the download path being under the Hermes scratch TMPDIR vs a normal
//         user directory?
//
// It runs the same four combinations against the SAME byte size the real export
// produces (5732 bytes), so the answer transfers directly to the acceptance run.
//
// Usage:
//   node scripts/s15-12b-download-probe.mjs [--out docs/evidence/s15-12b-download-probe.log]

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const OUT = arg('out', '') ? resolve(arg('out', '')) : null;
const BLOB_BYTES = Number(arg('bytes', '5732'));

const lines = [];
const log = (msg = '') => {
  lines.push(msg);
  console.log(msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(`${msg.error.message} (${msg.error.code})`));
        else res(msg.result);
        return;
      }
      if (msg.method) {
        for (const fn of this.handlers.get(msg.method) || []) fn(msg.params);
      }
    });
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rej(new Error(`${method} timed out`));
        }
      }, 20000);
    });
  }
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  return new Cdp(ws);
}

/** One probe run: launch Chrome with a given flavour, fire a blob download, report. */
async function runProbe({ label, incognito, downloadDir, port }) {
  const profileDir = mkdtempSync(join(tmpdir(), 's1512b-probe-profile-'));
  mkdirSync(downloadDir, { recursive: true });
  for (const f of readdirSync(downloadDir)) rmSync(join(downloadDir, f), { force: true, recursive: true });

  const flags = [
    '--no-first-run',
    '--no-default-browser-check',
    '--no-proxy-server',
    '--disable-features=Translate,MediaRouter',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--window-size=1200,800',
  ];
  if (incognito) flags.push('--incognito');
  const proc = spawn(CHROME, [...flags, 'about:blank'], { stdio: 'ignore' });

  const events = [];
  let browserCdp = null;
  let pageCdp = null;
  let setBehaviorError = null;
  try {
    // wait for the browser endpoint
    let version = null;
    for (let i = 0; i < 60 && !version; i += 1) {
      try {
        version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
      } catch {
        await sleep(250);
      }
    }
    if (!version) throw new Error('CDP browser endpoint never appeared');
    browserCdp = await connect(version.webSocketDebuggerUrl);
    browserCdp.on('Browser.downloadWillBegin', (p) =>
      events.push({ ev: 'begin', filename: p.suggestedFilename, guid: p.guid }),
    );
    browserCdp.on('Browser.downloadProgress', (p) =>
      events.push({ ev: 'progress', state: p.state, received: p.receivedBytes, total: p.totalBytes, guid: p.guid }),
    );
    try {
      await browserCdp.send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: downloadDir,
        eventsEnabled: true,
      });
    } catch (err) {
      setBehaviorError = err.message;
    }

    // a page target to fire the download from
    let target = null;
    for (let i = 0; i < 60 && !target; i += 1) {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (!target) await sleep(250);
    }
    if (!target) throw new Error('no page target');
    pageCdp = await connect(target.webSocketDebuggerUrl);
    await pageCdp.send('Runtime.enable');
    await pageCdp.send('Page.enable');

    const name = `s1512b-probe-${BLOB_BYTES}.zip`;
    await pageCdp.send('Runtime.evaluate', {
      expression: `(() => {
        const bytes = new Uint8Array(${BLOB_BYTES});
        for (let i = 0; i < bytes.length; i += 1) bytes[i] = i % 251;
        const blob = new Blob([bytes], { type: 'application/zip' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = ${JSON.stringify(name)};
        document.body.appendChild(a);
        a.click();
        return { href: url, size: blob.size };
      })()`,
      awaitPromise: true,
    });

    // give Chrome ample time to finalise
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (events.some((e) => e.ev === 'progress' && e.state === 'completed')) break;
      await sleep(300);
    }
    await sleep(1500);

    const onDisk = readdirSync(downloadDir).map((f) => ({
      name: f,
      bytes: statSync(join(downloadDir, f)).size,
    }));
    const finalState = [...events].reverse().find((e) => e.ev === 'progress')?.state || 'none';
    const wroteFile = onDisk.some((f) => f.name === name && f.bytes === BLOB_BYTES);

    log('');
    log(`### ${label}`);
    log(`  incognito=${incognito}  downloadDir=${downloadDir}`);
    log(`  setDownloadBehavior error: ${setBehaviorError ?? 'none'}`);
    log(`  final state: ${finalState}`);
    log(`  events: ${JSON.stringify(events)}`);
    log(`  dir after 15s: ${JSON.stringify(onDisk)}`);
    log(`  RESULT: ${wroteFile ? 'FINALISED — file on disk' : 'NOT FINALISED — nothing written'}`);
    return { label, incognito, downloadDir, finalState, wroteFile, onDisk, events, setBehaviorError };
  } finally {
    try {
      await browserCdp?.send('Browser.close');
    } catch {}
    try {
      proc.kill();
    } catch {}
    await sleep(800);
    try {
      rmSync(profileDir, { recursive: true, force: true });
    } catch {}
    for (const f of readdirSync(downloadDir)) rmSync(join(downloadDir, f), { force: true, recursive: true });
  }
}

async function main() {
  log('# S15-12b — download plumbing probe (no app code involved)');
  log(`# at: ${new Date().toISOString()}`);
  log(`# chrome: ${CHROME}`);
  log(`# blob size: ${BLOB_BYTES} bytes (the real export size measured in S15-12)`);
  log(`# TMPDIR: ${tmpdir()}`);

  const scratchDir = join(tmpdir(), 's1512b-probe-dl');
  const homeDir = 'C:/Users/PC/Downloads/s15-12b-probe';

  const results = [];
  results.push(await runProbe({ label: 'A — incognito + scratch TMPDIR download path', incognito: true, downloadDir: scratchDir, port: 9411 }));
  results.push(await runProbe({ label: 'B — incognito + normal user download path', incognito: true, downloadDir: homeDir, port: 9412 }));
  results.push(await runProbe({ label: 'C — fresh normal profile + scratch TMPDIR download path', incognito: false, downloadDir: scratchDir, port: 9413 }));
  results.push(await runProbe({ label: 'D — fresh normal profile + normal user download path', incognito: false, downloadDir: homeDir, port: 9414 }));

  log('');
  log('=== SUMMARY ===');
  for (const r of results) {
    log(`  ${r.wroteFile ? 'FINALISED' : 'NOT-FINALISED'}  ${r.label}  (finalState=${r.finalState})`);
  }
  const fixed = results.filter((r) => r.wroteFile);
  log(
    fixed.length
      ? `  => finalisation depends on: ${fixed
          .map((r) => `${r.incognito ? 'incognito' : 'normal-profile'}+${r.downloadDir.includes('Downloads') ? 'user-dir' : 'tmpdir'}`)
          .join(', ')}`
      : '  => NO configuration finalised a blob download on this workstation',
  );
  if (OUT) {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, `${lines.join('\n')}\n`);
  }
  if (existsSync(homeDir)) rmSync(homeDir, { recursive: true, force: true });
  if (existsSync(scratchDir)) rmSync(scratchDir, { recursive: true, force: true });
}

main().catch((err) => {
  log(`PROBE ERROR: ${err.stack || err.message}`);
  if (OUT) writeFileSync(OUT, `${lines.join('\n')}\n`);
  process.exitCode = 1;
});
