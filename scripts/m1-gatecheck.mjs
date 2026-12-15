// M1 gate evidence runner (local dev server against the tunnelled PG).
// Prints evidence only — never the workspace token itself.
import { createTwoFilesPatch } from 'diff';

const BASE = process.env.M1_BASE ?? 'http://127.0.0.1:3100';

function newJar() {
  return { cookie: null, workspaceId: null };
}

async function call(jar, method, path, body, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (jar.cookie) headers.cookie = jar.cookie;
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) {
    const tokenPart = setCookie.split(';')[0];
    jar.cookie = tokenPart;
    jar.rawSetCookie = setCookie;
  }
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return { status: response.status, json, headers: response.headers };
}

function cookieFlags(raw) {
  if (!raw) return '(no set-cookie)';
  const flags = raw
    .split(';')
    .map((part) => part.trim())
    .filter((part) => !part.startsWith('atoms_workspace_token=') && part.length > 0);
  return flags.join(' | ');
}

function log(title) {
  console.log(`\n=== ${title} ===`);
}

const A = newJar();
const B = newJar();

log('GATE 3a — POST /api/bootstrap issues an HttpOnly, SameSite=Lax cookie');
const bootA1 = await call(A, 'POST', '/api/bootstrap');
console.log('status:', bootA1.status, '| issuedToken:', bootA1.json.issuedToken, '| seeded:', bootA1.json.seeded);
console.log('Set-Cookie flags:', cookieFlags(A.rawSetCookie));
console.log('body keys:', Object.keys(bootA1.json).join(','));
console.log('token echoed in body?', JSON.stringify(bootA1.json).includes(A.cookie.split('=')[1]));

log('GATE 2 — bootstrap idempotency (same cookie, 3 POSTs total)');
const bootA2 = await call(A, 'POST', '/api/bootstrap');
const bootA3 = await call(A, 'POST', '/api/bootstrap');
for (const [label, boot] of [
  ['#1', bootA1.json],
  ['#2', bootA2.json],
  ['#3', bootA3.json],
]) {
  console.log(
    `${label}: issuedToken=${boot.issuedToken} seeded=${boot.seeded} projects=${boot.projects.length} ids=${boot.projects
      .map((p) => p.seedKey)
      .join(',')}`,
  );
}
const idsA = bootA3.json.projects.map((project) => project.id).sort();
console.log('project ids stable across calls:', JSON.stringify(idsA) === JSON.stringify(bootA1.json.projects.map((p) => p.id).sort()));

log('Workspace A — GET /api/projects');
const listA = await call(A, 'GET', '/api/projects');
console.log(
  'status:',
  listA.status,
  '| limit:',
  listA.json.limit,
  '| projects:',
  listA.json.projects.map((p) => `${p.title} (v${p.currentVersionNumber}, ${p.seedKey})`).join(' ; '),
);

log('GATE 1 — second anonymous workspace B, isolated project list');
const bootB = await call(B, 'POST', '/api/bootstrap');
console.log('B status:', bootB.status, '| projects:', bootB.json.projects.map((p) => p.title).join(','));
console.log('A workspaceId:', bootA1.json.workspaceId);
console.log('B workspaceId:', bootB.json.workspaceId);
console.log('workspaces differ:', bootA1.json.workspaceId !== bootB.json.workspaceId);
console.log('A cookie == B cookie:', A.cookie === B.cookie);

const targetOfA = listA.json.projects.find((p) => p.seedKey === 'lumen-roasters') ?? listA.json.projects[0];
console.log('\nTarget: A-owned project', targetOfA.id, `(${targetOfA.title})`);

log('GATE 1a — B cookie reads A project (GET /api/projects/<A id>)');
const crossGet = await call(B, 'GET', `/api/projects/${targetOfA.id}`);
console.log('status:', crossGet.status, '| error code:', crossGet.json.error?.code);

log('GATE 1b — B cookie deletes A project (DELETE /api/projects/<A id>)');
const crossDelete = await call(B, 'DELETE', `/api/projects/${targetOfA.id}`);
console.log('status:', crossDelete.status, '| error code:', crossDelete.json.error?.code);

log('GATE 1c — A project still exists after the cross-workspace delete attempt');
const stillThere = await call(A, 'GET', `/api/projects/${targetOfA.id}`);
console.log('status:', stillThere.status, '| title:', stillThere.json.project?.title);

log('GATE 3b — no cookie / bare x-workspace-id header are NOT credentials');
const noCookie = await fetch(`${BASE}/api/projects`);
console.log('no cookie GET /api/projects status:', noCookie.status);
const bareHeader = await fetch(`${BASE}/api/projects/${targetOfA.id}`, {
  headers: { 'x-workspace-id': bootB.json.workspaceId },
});
console.log('bare x-workspace-id header status:', bareHeader.status);
const spoofed = await call(A, 'GET', '/api/projects', undefined, {
  'x-workspace-id': bootB.json.workspaceId,
});
console.log(
  'A cookie + forged x-workspace-id -> project count:',
  spoofed.json.projects?.length,
  '(A sees its own projects only)',
);

log('GATE 8 — GET /api/projects/:id returns the real diff of current vs previous version');
const detailBefore = await call(A, 'GET', `/api/projects/${targetOfA.id}`);
const before = detailBefore.json;
console.log('version:', `v${before.version.number}`, 'source:', before.version.source);
console.log('versions:', before.versions.map((v) => `v${v.number}(${v.source})`).join(' -> '));
console.log('files:', Object.keys(before.files).join(', '));
console.log('diff:', JSON.stringify({ from: before.diff.from, to: before.diff.to, files: before.diff.files.map((f) => `${f.path}:${f.status}(+${f.additions}/-${f.deletions})`), additions: before.diff.additions, deletions: before.diff.deletions }));
console.log('messages:', before.messages.map((m) => `${m.role}${m.agent ? `/${m.agent}` : ''}`).join(', '));

const serverPatch = before.diff.files.find((f) => f.path === 'index.html')?.patch ?? '';
console.log('seeded v' + before.diff.from.number + '->v' + before.diff.to.number + ' patch mentions the new section:', serverPatch.includes('Tasting notes') || serverPatch.includes('notes-grid'));
console.log('seeded diff file statuses:', before.diff.files.map((f) => `${f.path}:${f.status}`).join(', '));

log('GATE 4 — manual save creates Version N+1 (source: manual)');
const marker = `  <!-- M1 manual save marker ${Date.now()} -->\n`;
const editedFiles = { ...before.files };
editedFiles['index.html'] = before.files['index.html'].replace('</body>', `${marker}</body>`);
const saved = await call(A, 'POST', `/api/projects/${targetOfA.id}/files`, { files: editedFiles });
console.log('status:', saved.status, '| new version:', `v${saved.json.version?.number}`, '| source:', saved.json.version?.source, '| label:', saved.json.version?.label);
console.log('diff vs previous:', saved.json.diff.files.map((f) => `${f.path}:${f.status}(+${f.additions}/-${f.deletions})`).join(' ; '));

// Independent check: recompute the same diff locally from the two snapshots we hold.
const independentPatch = createTwoFilesPatch(
  'index.html',
  'index.html',
  before.files['index.html'],
  editedFiles['index.html'],
  '',
  '',
  { context: 3 },
)
  .split('\n')
  .slice(2)
  .join('\n')
  .trimEnd();
const normalize = (patch) => patch.slice(Math.max(0, patch.indexOf('@@')));
const savedPatch = normalize(saved.json.diff.files.find((f) => f.path === 'index.html')?.patch ?? '');
const localPatch = normalize(independentPatch);
console.log('GATE 8 — server diff === locally recomputed diff of the same two snapshots:', savedPatch === localPatch);
if (savedPatch !== localPatch) {
  console.log('server:\n' + savedPatch + '\nlocal:\n' + localPatch);
}

const detailAfter = await call(A, 'GET', `/api/projects/${targetOfA.id}`);
const after = detailAfter.json;
console.log('detail now: currentVersion =', `v${after.version.number}`, '| editingVersion =', after.project.currentVersionId === after.version.id);
console.log('files contain marker:', after.files['index.html'].includes(marker.trim()));
console.log('diff from v' + after.diff.from.number + ' -> v' + after.diff.to.number + ':', after.diff.files.map((f) => f.path).join(','));
const changed = after.diff.files.find((f) => f.path === 'index.html');
console.log('patch body:\n' + (changed?.patch ?? '(none)'));

log('GATE 6 — persistence: re-reading the project returns messages, versions, current files');
const reread = await call(A, 'GET', `/api/projects/${targetOfA.id}`);
console.log(
  'messages:',
  reread.json.messages.length,
  '| versions:',
  reread.json.versions.length,
  '| files:',
  Object.keys(reread.json.files).length,
  '| version:',
  `v${reread.json.version.number}`,
);

log('Project limit constant + create/delete round trip');
const created = await call(A, 'POST', '/api/projects', { title: 'Gate probe project', mode: 'engineer' });
console.log('POST /api/projects status:', created.status, '| id:', created.json.project?.id, '| v1 source:', created.json.version?.source);
const deleted = await call(A, 'DELETE', `/api/projects/${created.json.project.id}`);
console.log('DELETE status:', deleted.status, '| deleted:', deleted.json.deleted);
const afterDelete = await call(A, 'GET', `/api/projects/${created.json.project.id}`);
console.log('GET deleted project status:', afterDelete.status, '| code:', afterDelete.json.error?.code);

