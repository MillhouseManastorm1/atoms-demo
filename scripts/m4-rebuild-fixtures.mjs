// Rebuilds src/lib/seed/fixtures.ts around the generated Crewboard seed while
// keeping the hand-authored crash fixture and starter files byte-identical.
//
//   node scripts/m4-rebuild-fixtures.mjs [--apply]
//
// Without --apply it prints what it would write (dry run).

import { readFileSync, writeFileSync } from 'node:fs';

const APPLY = process.argv.includes('--apply');
const PATH = 'src/lib/seed/fixtures.ts';
const source = readFileSync(PATH, 'utf8');
const lines = source.split('\n');

function slice(fromLine1, toLine1) {
  return lines.slice(fromLine1 - 1, toLine1).join('\n');
}

// Hand-authored blocks kept verbatim (1-indexed, inclusive).
const CRASH_BLOCK = slice(514, 653); // CRASH_INDEX / CRASH_CSS / CRASH_JS / CRASH_FILES
const CRASH_PROJECT = slice(747, 793); // the crash-lab SeedProject entry
const STARTER_BLOCK = slice(796, lines.length); // STARTER_FILES + trailing newline

if (!CRASH_BLOCK.startsWith('const CRASH_INDEX')) throw new Error('crash block moved');
if (!CRASH_PROJECT.trimStart().startsWith('{\n    seedKey: \'crash-lab\'')) {
  throw new Error('crash project entry moved');
}
if (!STARTER_BLOCK.startsWith('/** Title + mode used when')) {
  throw new Error('starter block moved');
}

const header = `import { CREWBOARD_SEED } from './crewboard';
import type { SeedProject } from './types';

export type { SeedMessage, SeedProject, SeedVersion } from './types';

/**
 * Seed fixtures (blueprint v4.1 §6-M1, M4 rework).
 *
 * Two projects are copied into every workspace by \`ensureSeedProjects\`:
 *
 *   1. \`crewboard\` — the M4 showcase app. It is **not** hand-authored: it is the
 *      output of the real generation pipeline, baked by \`scripts/m4-bake-seed.mjs\`
 *      from \`docs/evidence/m4-seed.log.snapshot.json\` (see \`src/lib/seed/crewboard.ts\`
 *      for the run ids, the model and the two prompts). Its version chain carries
 *      \`source: 'ai'\` on the two generated snapshots and the real stored step
 *      events, so the Activity Card and the diff panel show what actually happened.
 *   2. \`crash-lab\`  — hand-authored fixture whose preview throws a GENUINE runtime
 *      TypeError, so Console / Issue Report capture can be verified without faking
 *      an error message.
 *
 * Both snapshots pass \`validateProjectFiles\`, i.e. they obey exactly the rules a
 * user's manual save must obey. \`ensureSeedProjects\` re-checks that on every call.
 */

/** The seed a fresh workspace opens on (the showcase, not the broken one). */
export const DEFAULT_SEED_KEY = 'crewboard';

/* ------------------------------------------------------------------------- *
 * Seed 1 — Crash Lab (hand-authored runtime-error fixture)
 *
 * Declared first: \`SEED_PROJECTS\` below reads \`CRASH_FILES\` at module load, and a
 * \`const\` used before its declaration would throw at runtime.
 * ------------------------------------------------------------------------- */

${CRASH_BLOCK}

/* ------------------------------------------------------------------------- *
 * Seed list — showcase first (that is what a fresh workspace opens on)
 * ------------------------------------------------------------------------- */

export const SEED_PROJECTS: SeedProject[] = [
  CREWBOARD_SEED,
${CRASH_PROJECT}
];

${STARTER_BLOCK}
`;

console.log(`dry_run=${!APPLY}`);
console.log(`new_length=${header.split('\n').length} lines (was ${lines.length})`);
console.log(`crash_block_chars=${CRASH_BLOCK.length} crash_project_chars=${CRASH_PROJECT.length} starter_chars=${STARTER_BLOCK.length}`);
if (APPLY) {
  writeFileSync(PATH, header);
  console.log(`wrote ${PATH}`);
}
