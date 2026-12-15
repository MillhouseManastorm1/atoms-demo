// Bakes a real generated project into the seed fixtures.
//
// Input  : docs/evidence/m4-seed.log.snapshot.json  (written by m4-live.mjs --mode seed)
//          a `<number>\t<files_json>` TSV of the same project's version rows, pulled
//          straight out of the deployed PostgreSQL (scripts/m4-pull-versions.sh)
// Output : src/lib/seed/crewboard.ts
//
// Nothing here invents content: the files, labels, prompts, sources and step
// events are copied from what the pipeline committed and the server stored. The
// only transformation is that per-chunk `file.delta` events and `heartbeat`
// events are dropped — they never render as a row in the Activity Card and would
// add ~70 KB of stream internals to the bundle.
//
//   node scripts/m4-bake-seed.mjs --snapshot docs/evidence/m4-seed.log.snapshot.json \
//     --versions /tmp/m4-version-files.tsv --out src/lib/seed/crewboard.ts

import { readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const SNAPSHOT = arg('snapshot');
const VERSIONS = arg('versions');
const OUT = arg('out', 'src/lib/seed/crewboard.ts');

if (!SNAPSHOT || !VERSIONS) {
  console.error('usage: node scripts/m4-bake-seed.mjs --snapshot <json> --versions <tsv> [--out <ts>]');
  process.exit(2);
}

const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));

/** number -> files record, straight from the versions table. */
const versionFiles = new Map();
for (const line of readFileSync(VERSIONS, 'utf8').split(/\r?\n/)) {
  if (line.trim().length === 0) continue;
  const tab = line.indexOf('\t');
  if (tab < 0) continue;
  const number = Number(line.slice(0, tab));
  const files = JSON.parse(line.slice(tab + 1));
  versionFiles.set(number, files);
}

const KEEP_EVENT_TYPES = new Set([
  'run.started',
  'agent.switch',
  'plan',
  'assistant.message',
  'file.start',
  'file.end',
  'version.created',
  'run.completed',
]);

function trimEvents(events) {
  const kept = [];
  let dropped = 0;
  for (const event of events ?? []) {
    if (KEEP_EVENT_TYPES.has(event.type)) kept.push(event);
    else dropped += 1;
  }
  return { kept, dropped };
}

const labels = new Map(snapshot.versions.map((version) => [version.number, version]));
const ordered = [...snapshot.versions].sort((left, right) => left.number - right.number);

const versionEntries = [];
let droppedEvents = 0;
for (const version of ordered) {
  const files = versionFiles.get(version.number);
  if (!files) throw new Error(`no files_json for version ${version.number}`);
  versionEntries.push({
    number: version.number,
    source: version.source,
    label: version.label,
    prompt: version.prompt,
    files,
    summary: version.summary,
  });
}

// The server stores the version pointer on the assistant message; replay the turns
// in the order they happened (question first), whatever order the row tie gave.
const roleRank = { user: 0, assistant: 1, system: 2 };
const messages = [...snapshot.messages].sort((left, right) => {
  const leftVersion = left.versionNumber ?? 0;
  const rightVersion = right.versionNumber ?? 0;
  if (leftVersion !== rightVersion) return leftVersion - rightVersion;
  return (roleRank[left.role] ?? 9) - (roleRank[right.role] ?? 9);
});

const messageEntries = messages.map((message) => {
  const { kept, dropped } = trimEvents(message.events);
  droppedEvents += dropped;
  return {
    role: message.role,
    agent: message.agent,
    content: message.content,
    events: kept,
    versionNumber: message.versionNumber,
  };
});

function literal(value) {
  return JSON.stringify(value, null, 2);
}

const body = `const versions: SeedVersion[] = ${literal(versionEntries)};

const messages: SeedMessage[] = ${literal(messageEntries)};

export const CREWBOARD_SEED: SeedProject = {
  seedKey: 'crewboard',
  title: 'Crewboard 2026 — internal talk tracker',
  mode: 'team',
  versions,
  messages,
};
`;

const header = `import type { SeedMessage, SeedProject, SeedVersion } from './types';

/**
 * The M4 showcase seed — CREWBOARD.
 *
 * GENERATED FILE: do not hand-edit. Re-run \`node scripts/m4-bake-seed.mjs\` with a
 * fresh snapshot instead. Every string below came out of the real pipeline; the
 * provenance is:
 *
 *   deployment      ${snapshot.base}
 *   runtime         ${snapshot.runtime} (OpenAI-compatible channel, model selected by the host .env)
 *   build run       ${snapshot.runId}
 *   polish run      ${snapshot.polishRunId}
 *   generated at    ${snapshot.capturedAt}
 *   evidence        docs/evidence/m4-seed.log (+ .ndjson, + .snapshot.json)
 *
 * Version chain (append-only, exactly as the server stored it):
 *   1  seed  Initial scaffold            — the empty project every workspace starts from
 *   2  ai    ${labels.get(2)?.label ?? ''}
 *   3  ai    ${labels.get(3)?.label ?? ''}
 *
 * ${droppedEvents} \`file.delta\` / \`heartbeat\` events were dropped while baking: they are
 * stream internals, they never render in the Activity Card, and they would add
 * ~70 KB to the bundle. Everything the UI shows is unchanged.
 */
${body}`;

writeFileSync(OUT, header);
console.log(`wrote ${OUT}`);
console.log(`versions: ${versionEntries.map((v) => `${v.number}:${v.source}(${Object.keys(v.files).length} files)`).join(' ')}`);
console.log(`messages: ${messageEntries.length} (${messageEntries.map((m) => `${m.role}/${m.agent ?? '-'}/v${m.versionNumber ?? '-'}/${m.events.length}ev`).join(' ')})`);
console.log(`dropped stream-internal events: ${droppedEvents}`);
console.log(`total file chars: ${Object.values(versionFiles.get(3) ?? {}).join('').length}`);
