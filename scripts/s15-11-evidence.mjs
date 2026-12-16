// S15-11 evidence generator: turn the untrimmed m5-audit log into the committed copy.
//
// Why this exists (see docs/evidence/s15-11-README.md): scripts/m5-audit.mjs section 1
// runs `git grep` over the WHOLE working tree, and every evidence log committed in a
// previous milestone matches the literal pattern (the logs discuss secret handling and
// quote the pattern they searched for). So section 1 grows with each milestone, and the
// committed log itself becomes part of the next run's input. Publishing the untrimmed
// hit lines is what took m5-secret-audit.log from 1,303 to 29,112 lines.
//
// This generator therefore copies the full log VERBATIM except section 1's matched
// lines, which are replaced by a count and an in-line note. Sections 0 and 2-7 and the
// verdict are byte-identical to the full run.
//
//   node scripts/s15-11-evidence.mjs \
//        --full "F:/hand/技术文档/temp/_m5audit-out/s15-11-audit-full.log" \
//        --out  docs/evidence/s15-11-audit.log
//
// Read-only with respect to git: it reads one file and writes one file.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const FULL = resolve(arg('full', ''));
const OUT = resolve(arg('out', 'docs/evidence/s15-11-audit.log'));
const NOTE_PATH = arg('note-path', '');

if (!FULL || !existsSync(FULL)) {
  console.error(`full log not found: ${FULL || '(no --full given)'}`);
  process.exit(2);
}

const raw = readFileSync(FULL, 'utf8');
const lines = raw.split('\n');

const findSection = (title) => {
  const i = lines.findIndex((l) => l.startsWith(`=== ${title}`));
  if (i < 0) throw new Error(`section not found: ${title}`);
  return i;
};

const s1 = findSection('1. literal v4.1 pattern over the working tree');
const s2 = findSection('2. literal v4.1 pattern over every commit in every ref');
const verdict = findSection('verdict');

// section 1 = header line, the git-grep command line, the `hits: N` line, then the hits
const hitsLine = lines[s1 + 2] ?? '';
const hitsMatch = /^hits:\s*(\d+)\s*$/.exec(hitsLine);
if (!hitsMatch) throw new Error(`section 1 shape changed, expected "hits: N" at +2, got: ${hitsLine}`);
const hitCount = Number(hitsMatch[1]);

// guard: the region we drop must really be the matched lines of section 1 only
const dropped = lines.slice(s1 + 3, s2);
if (dropped.some((l) => l.startsWith('=== '))) throw new Error('refusing: section boundaries are not clean');
// section 1 is followed by exactly one blank line before the next section heading
let trailingBlank = 0;
while (dropped.length && dropped[dropped.length - 1].trim() === '') {
  dropped.pop();
  trailingBlank += 1;
}
if (trailingBlank > 1) throw new Error(`refusing: ${trailingBlank} blank lines before section 2`);
if (dropped.length !== hitCount) {
  throw new Error(`refusing: section 1 claims ${hitCount} hits but ${dropped.length} lines follow`);
}

// verdict must be present and all-PASS in the source, else there is nothing to publish
const verdictBlock = lines.slice(verdict);
if (!verdictBlock.some((l) => /RESULT: ALL PASS/.test(l))) {
  throw new Error('refusing: the source log does not say "RESULT: ALL PASS"');
}

const note = [
  `--- (trimmed) the ${hitCount} matched lines above are omitted from this committed copy.`,
  '--- Reason: this script re-scans every committed evidence log, so publishing the hit',
  '--- lines enlarges each milestone log and the next audit\u2019s section 1 input with it',
  `--- (self-scan amplification: the untrimmed run is ${lines.length - 1} lines). Section 3`,
  '--- adjudicates every one of those hits; the untrimmed log is kept OUTSIDE the repo at',
  `---   ${NOTE_PATH || FULL}`,
  '--- Same treatment as S15-05 / S15-06 / S15-07. No other byte of this log is altered:',
  '--- the header, section 0, sections 2-7 and the verdict are copied verbatim.',
  '',
];

const out = [...lines.slice(0, s1 + 3), ...note, ...lines.slice(s2)].join('\n');

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, out);

const outLines = out.split('\n').length - 1;
console.log(`full:    ${FULL}`);
console.log(`        ${lines.length - 1} lines, section 1 hits ${hitCount}`);
console.log(`trimmed: ${OUT}`);
console.log(`        ${outLines} lines (dropped ${hitCount} hit lines, kept everything else)`);
console.log(`verdict in source: ${/RESULT: ALL PASS/.test(raw) ? 'ALL PASS' : 'NOT PASS'}`);
