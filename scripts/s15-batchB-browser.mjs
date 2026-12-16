// Stage 1.5 Batch B real-browser verification (headless Chrome over CDP).
//
// Proves in a real browser against a production Next.js server:
//   1. /p/[slug] makes zero /api/* requests on load and renders "Remix in Workbench";
//   2. Clicking "Remix in Workbench" in a clean (cookie-less) browser mints a session,
//      redirects to /?p=<remixId>, and opens the remixed project with empty chat;
//   3. Code tab displays "↓ Export Project" pinned at the bottom of the file tree;
//   4. Switching projects closes & resets the Publish popover (key={detail.project.id});
//   5. S15-10 polish: zero form fields missing id/name across Workbench, Code, Publish,
//      and Home; chips scrollbar hidden; expanded Activity Card "Plan" never squeezed;
//   6. Zero JS console errors and zero uncaught page exceptions.
//
// Usage:
//   BASE=http://127.0.0.1:3108 node scripts/s15-batchB-browser.mjs \
//     --out docs/evidence/s15-batchB-browser.log

import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const BASE = (process.env.BASE || 'http://127.0.0.1:3108').replace(/\/+$/, '');
const OUT = arg('out', '') ? resolve(arg('out', '')) : null;
const CDP_PORT = Number(arg('port', '9338'));
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const lines = [];
let passed = 0;
let failed = 0;

function log(msg = '') {
  lines.push(msg);
  console.log(msg);
}

function check(label, cond, detail = '') {
  if (cond) {
    passed += 1;
    log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed += 1;
    log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
        else res(msg.result);
      } else if (msg.method) {
        const list = this.handlers.get(msg.method) || [];
        for (const fn of list) fn(msg.params || {});
      }
    });
  }

  on(method, fn) {
    const list = this.handlers.get(method) || [];
    list.push(fn);
    this.handlers.set(method, list);
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${res.exceptionDetails.text || JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }
}

async function waitFor(fn, timeoutMs = 12000, stepMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await sleep(stepMs);
  }
  return null;
}

async function setupPublishedSlug() {
  const bootRes = await fetch(`${BASE}/api/bootstrap`, { method: 'POST' });
  const cookieMatch = /atoms_workspace_token=([^;]+)/.exec(bootRes.headers.get('set-cookie') || '');
  const cookie = `atoms_workspace_token=${cookieMatch[1]}`;
  const boot = await bootRes.json();
  const crew = boot.projects.find((p) => p.seedKey === 'crewboard');
  const pubRes = await fetch(`${BASE}/api/projects/${crew.id}/publish`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: '{}',
  });
  const pub = await pubRes.json();
  return pub.publication.slug;
}

async function main() {
  log('# Stage 1.5 Batch B Real-Browser Verification');
  log(`# at: ${new Date().toISOString()}`);
  log(`# base: ${BASE}`);
  log('');

  const slug = await setupPublishedSlug();
  log(`Prepared published slug: ${slug}`);

  const profileDir = mkdtempSync(join(tmpdir(), 'atoms-batchb-chrome-'));
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profileDir}`,
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let ws = null;
  const consoleErrors = [];
  const pageExceptions = [];
  const publicApiRequests = [];
  let trackingPublicLoad = false;

  try {
    const target = await waitFor(async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
        const list = await res.json();
        return list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || null;
      } catch {
        return null;
      }
    }, 10000);
    if (!target) throw new Error('Chrome CDP target did not appear');

    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });

    const cdp = new CdpClient(ws);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        const txt = (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        if (!txt.includes('favicon.ico')) consoleErrors.push(txt);
      }
    });
    cdp.on('Runtime.exceptionThrown', (p) => {
      pageExceptions.push(p.exceptionDetails?.text || 'uncaught exception');
    });
    cdp.on('Network.requestWillBeSent', (p) => {
      if (trackingPublicLoad && p.request?.url?.includes('/api/')) {
        publicApiRequests.push(p.request.url);
      }
    });

    // 1. Load /p/[slug] in clean browser
    log('');
    log('=== §1 Public page /p/[slug] load & Remix in Workbench ===');
    trackingPublicLoad = true;
    await cdp.send('Page.navigate', { url: `${BASE}/p/${slug}` });
    const remixBtnReady = await waitFor(() =>
      cdp.eval(`Boolean(document.querySelector('[data-testid="public-remix-button"]'))`),
    );
    await sleep(500);
    trackingPublicLoad = false;

    check('Remix in Workbench button rendered on /p/[slug]', Boolean(remixBtnReady));
    check('Zero /api/* requests made during /p/[slug] page load', publicApiRequests.length === 0, `reqs=${publicApiRequests.length}`);

    // Click Remix in Workbench -> should redirect to /?p=<remixId>
    await cdp.eval(`document.querySelector('[data-testid="public-remix-button"]').click()`);
    const landedOnWorkbench = await waitFor(() =>
      cdp.eval(`window.location.pathname === '/' && window.location.search.includes('p=') && Boolean(document.querySelector('[data-testid="project-select"]'))`),
      15000,
    );
    check('Clicking Remix in Workbench redirects to /?p=<id> and boots Workbench', Boolean(landedOnWorkbench));

    const remixState = await cdp.eval(`(() => {
      const sel = document.querySelector('[data-testid="project-select"]');
      const selectedLabel = sel && sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : '';
      const emptyChat = Boolean(document.querySelector('[data-testid="chat-empty-state"]'));
      return { url: window.location.href, selectedLabel, emptyChat };
    })()`);
    check('Workbench opened the remixed project with (remix) title', Boolean(remixState?.selectedLabel?.includes('(remix)')), `title="${remixState?.selectedLabel}"`);
    check('Remixed project starts with clean conversation (empty state)', remixState?.emptyChat === true);

    // 2. Code tab: Export button + named textarea
    log('');
    log('=== §2 Code tab: Export Project button & a11y ===');
    await cdp.eval(`document.querySelector('[data-testid="tab-code"]').click()`);
    const exportBtn = await waitFor(() =>
      cdp.eval(`(() => {
        const b = document.querySelector('[data-testid="export-project-button"]');
        const ta = document.querySelector('[data-testid="code-editor"]');
        return b && ta ? { text: b.textContent.trim(), disabled: b.disabled, taId: ta.id, taName: ta.name } : null;
      })()`),
    );
    check('↓ Export Project button rendered and enabled in Code file tree', Boolean(exportBtn) && exportBtn.text.includes('Export Project') && !exportBtn.disabled, JSON.stringify(exportBtn));
    check('Code editor textarea carries id and name', exportBtn?.taId === 'code-editor' && exportBtn?.taName === 'code-editor');

    // 3. Publish popover a11y + project-switch reset (key={detail.project.id})
    log('');
    log('=== §3 Publish popover a11y & project-switch reset ===');
    await cdp.eval(`document.querySelector('[data-testid="publish-button"]').click()`);
    const popSelect = await waitFor(() =>
      cdp.eval(`(() => {
        const s = document.querySelector('[data-testid="publish-version-select"]');
        return s ? { id: s.id, name: s.name } : null;
      })()`),
    );
    check('Publish version select carries id and name', popSelect?.id === 'publish-version-select' && popSelect?.name === 'publish-version-select');

    // Check every form field currently in DOM has id and name
    const missingInWorkbench = await cdp.eval(`
      Array.from(document.querySelectorAll('input, textarea, select'))
        .filter((el) => !el.id || !el.name)
        .map((el) => el.tagName + ':' + (el.getAttribute('data-testid') || ''))
    `);
    check('Zero form fields missing id/name in Workbench + Code + Publish Popover', Array.isArray(missingInWorkbench) && missingInWorkbench.length === 0, JSON.stringify(missingInWorkbench));

    // Switch project via project-select -> popover should close & reset
    await cdp.eval(`(() => {
      const sel = document.querySelector('[data-testid="project-select"]');
      const other = Array.from(sel.options).find((o) => o.value !== sel.value && o.textContent.includes('Crewboard 2026'));
      if (other) {
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(sel, other.value);
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    })()`);
    const switchedToCrewboard = await waitFor(() =>
      cdp.eval(`Boolean(document.querySelector('[data-testid="chat-message"]'))`),
    );
    const popoverStillOpen = await cdp.eval(`Boolean(document.querySelector('[data-testid="publish-popover"]'))`);
    check('Switched to Crewboard seed project', Boolean(switchedToCrewboard));
    check('Publish popover automatically closed & reset on project switch', popoverStillOpen === false);

    // 4. S15-10 ChatPane polish: chips scrollbar hidden + Plan label never squeezed
    log('');
    log('=== §4 S15-10 ChatPane polish (Plan label + chips scrollbar + Home a11y) ===');
    const chipsStyle = await cdp.eval(`(() => {
      const el = document.querySelector('[data-testid="preset-chips"]');
      return el ? { scrollbarWidth: getComputedStyle(el).scrollbarWidth, cls: el.className } : null;
    })()`);
    check('Preset chips container hides native scrollbar', chipsStyle?.scrollbarWidth === 'none' || Boolean(chipsStyle?.cls?.includes('scrollbar-width:none')), JSON.stringify(chipsStyle));

    // Expand Activity Card on Crewboard and verify "Plan" span is not truncated/squeezed
    await cdp.eval(`(() => {
      const buttons = Array.from(document.querySelectorAll('article button'));
      const toggle = buttons.find((b) => b.textContent && b.textContent.includes('Processed'));
      if (toggle) toggle.click();
    })()`);
    const planCheck = await waitFor(() =>
      cdp.eval(`(() => {
        const spans = Array.from(document.querySelectorAll('ol li span'));
        const planSpan = spans.find((s) => s.textContent === 'Plan');
        if (!planSpan) return null;
        const rect = planSpan.getBoundingClientRect();
        return {
          found: true,
          text: planSpan.textContent,
          width: Math.round(rect.width),
          scrollWidth: planSpan.scrollWidth,
          clientWidth: planSpan.clientWidth,
          cls: planSpan.className,
        };
      })()`),
      5000,
    );
    check('Expanded Activity Card "Plan" label has shrink-0 whitespace-nowrap and is not squeezed', Boolean(planCheck?.found) && planCheck.cls.includes('shrink-0') && planCheck.cls.includes('whitespace-nowrap') && planCheck.scrollWidth <= planCheck.clientWidth + 1, JSON.stringify(planCheck));

    // Navigate Home and verify 0 missing id/name
    await cdp.eval(`document.querySelector('[data-testid="brand-home"]').click()`);
    await waitFor(() => cdp.eval(`Boolean(document.querySelector('[data-testid="home-composer"]'))`));
    const missingInHome = await cdp.eval(`
      Array.from(document.querySelectorAll('input, textarea, select'))
        .filter((el) => !el.id || !el.name)
        .map((el) => el.tagName)
    `);
    check('Zero form fields missing id/name on Home', Array.isArray(missingInHome) && missingInHome.length === 0);

    // 5. Console & exception cleanliness
    log('');
    log('=== §5 Console & uncaught exceptions ===');
    check('Zero JS console errors', consoleErrors.length === 0, JSON.stringify(consoleErrors));
    check('Zero uncaught page exceptions', pageExceptions.length === 0, JSON.stringify(pageExceptions));
  } finally {
    try {
      if (ws && ws.readyState === WebSocket.OPEN) ws.close();
    } catch {}
    try {
      chrome.kill('SIGTERM');
    } catch {}
    await sleep(400);
    rmSync(profileDir, { recursive: true, force: true });
  }

  log('');
  log(`=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (OUT) {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, `${lines.join('\n')}\n`, 'utf8');
  }
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
