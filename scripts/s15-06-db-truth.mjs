// S15-06 database truth — the public page's read, proven at the SQL level.
//
//   DATABASE_URL=postgresql://postgres@127.0.0.1:55433/atoms_s15_06_ev \
//     BASE=http://127.0.0.1:3106 node scripts/s15-06-db-truth.mjs --out docs/evidence/s15-06-db-truth.log
//
// The HTTP and browser probes prove what a visitor sees. This one proves WHY: it
// publishes a project, edits a draft, and then shows, side by side,
//
//   1. `projects.current_version_id` (the draft pointer) having moved to vN+1,
//   2. `publications.live_version_id` still pointing at vN,
//   3. the exact query `/p/[slug]` runs, returning vN and never touching
//      `projects.current_version_id`.
//
// It reads `DATABASE_URL` from the environment only (never printed) and writes the
// throwaway project it creates, so it leaves the database as it found it plus one
// project.

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import postgres from 'postgres';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const BASE = (process.env.BASE ?? 'http://127.0.0.1:3106').replace(/\/$/, '');
const OUT = arg('out', '');
const DATABASE_URL = process.env.DATABASE_URL;

if (OUT) {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, '');
}
function log(line = '') {
  console.log(line);
  if (OUT) appendFileSync(OUT, `${line}\n`);
}
let failures = 0;
function check(name, ok, detail = '') {
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

const jar = new Map();
async function api(path, init = {}) {
  const headers = { ...(init.headers ?? {}) };
  if (jar.size > 0) headers.cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  if (init.body !== undefined && !headers['content-type']) headers['content-type'] = 'application/json';
  const response = await fetch(`${BASE}${path}`, { ...init, headers, cache: 'no-store' });
  for (const raw of response.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(';');
    const index = pair.indexOf('=');
    if (index > 0) jar.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
  }
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, json };
}

if (!DATABASE_URL) {
  console.error('DATABASE_URL is not set');
  process.exit(2);
}
const sql = postgres(DATABASE_URL, { max: 1, connect_timeout: 10, onnotice: () => {} });

log('S15-06 database truth — draft pointer vs live pointer vs the public query');
log(`Base URL: ${BASE}`);
log(`Started:  ${new Date().toISOString()}`);
log('');

try {
  const boot = await api('/api/bootstrap', { method: 'POST' });
  const crewboard = (boot.json?.projects ?? []).find((p) => p.seedKey === 'crewboard') ?? boot.json?.projects?.[0];
  const projectId = crewboard.id;
  const detail = await api(`/api/projects/${projectId}`);
  const files = detail.json?.files ?? {};
  log(`workspace: ${boot.json?.workspaceId}`);
  log(`project:   ${projectId}`);
  log('');

  const publish = await api(`/api/projects/${projectId}/publish`, { method: 'POST', body: JSON.stringify({}) });
  const slug = publish.json?.publication?.slug;
  check('published', publish.status === 200 && typeof slug === 'string', `slug=${slug}`);

  const query = `
    SELECT p.id                              AS project_id,
           p.current_version_id              AS draft_pointer,
           cv.number                         AS draft_number,
           pub.live_version_id                AS live_pointer,
           lv.number                         AS live_number,
           pub.slug,
           pub.is_active
      FROM publications pub
      JOIN projects p ON p.id = pub.project_id
      LEFT JOIN versions cv ON cv.id = p.current_version_id
      LEFT JOIN versions lv ON lv.id = pub.live_version_id
     WHERE pub.project_id = $1`;

  const afterPublish = await sql.unsafe(query, [projectId]);
  log('--- after publish: both pointers agree');
  log(JSON.stringify(afterPublish[0] ?? null, null, 1));
  check(
    'live pointer equals the draft pointer right after publishing',
    afterPublish[0]?.live_pointer === afterPublish[0]?.draft_pointer,
    `live=${afterPublish[0]?.live_number} draft=${afterPublish[0]?.draft_number}`,
  );
  log('');

  const draftFiles = {
    ...files,
    'index.html': files['index.html'].replace('</body>', '<p id="db-truth-draft">S15-06-DB-TRUTH-DRAFT</p></body>'),
  };
  const saved = await api(`/api/projects/${projectId}/files`, {
    method: 'POST',
    body: JSON.stringify({ files: draftFiles, label: 'S15-06 db-truth draft' }),
  });
  check('draft saved', saved.status === 200, `versionNumber=${saved.json?.version?.number}`);
  log('');

  const afterDraft = await sql.unsafe(query, [projectId]);
  log('--- after saving a draft: the pointers diverge');
  log(JSON.stringify(afterDraft[0] ?? null, null, 1));
  check(
    'the draft pointer moved to a new version',
    afterDraft[0]?.draft_pointer !== afterPublish[0]?.draft_pointer,
    `draft v${afterDraft[0]?.draft_number}`,
  );
  check(
    'the live pointer did NOT move',
    afterDraft[0]?.live_pointer === afterPublish[0]?.live_pointer,
    `live v${afterDraft[0]?.live_number}`,
  );
  log('');

  log('--- the exact read `/p/[slug]` performs (no projects.current_version_id)');
  log(`SELECT ... FROM publications JOIN versions ON (versions.id = live_version_id AND versions.project_id = publications.project_id)
 WHERE publications.slug = '${slug}' AND publications.is_active = true`);
  const publicRead = await sql`
    SELECT pub.slug,
           pub.title,
           pub.live_version_id,
           v.number AS live_number,
           (SELECT cv.number FROM projects p JOIN versions cv ON cv.id = p.current_version_id WHERE p.id = pub.project_id) AS draft_number,
           (v.files_json->>'index.html') LIKE '%S15-06-DB-TRUTH-DRAFT%' AS live_payload_has_draft_marker,
           (SELECT (cv.files_json->>'index.html') LIKE '%S15-06-DB-TRUTH-DRAFT%' FROM projects p JOIN versions cv ON cv.id = p.current_version_id WHERE p.id = pub.project_id) AS draft_payload_has_marker
      FROM publications pub
      JOIN versions v ON v.id = pub.live_version_id AND v.project_id = pub.project_id
     WHERE pub.slug = ${slug} AND pub.is_active = true
     LIMIT 1`;
  const row = publicRead[0];
  log(JSON.stringify(row ?? null, null, 1));
  check('the public read returns the LIVE version', row?.live_number === afterDraft[0]?.live_number, `live v${row?.live_number}`);
  check('the draft really does contain the marker', row?.draft_payload_has_marker === true, 'draft files_json has the marker');
  check('the live payload does NOT contain the marker', row?.live_payload_has_draft_marker === false, 'live files_json is clean');
  log('');

  log('=== SUMMARY ===');
  log(`checks failed: ${failures}`);
  log(failures === 0 ? 'RESULT: ALL PASS' : 'RESULT: FAILURES PRESENT');
} catch (err) {
  check('script ran to the end', false, err?.stack ?? String(err));
  log('');
  log('=== SUMMARY ===');
  log(`checks failed: ${failures}`);
  log('RESULT: FAILURES PRESENT');
} finally {
  await sql.end({ timeout: 5 });
  process.exit(failures === 0 ? 0 : 1);
}
