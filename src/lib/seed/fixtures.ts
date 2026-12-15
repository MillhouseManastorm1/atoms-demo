import { CREWBOARD_SEED } from './crewboard';
import type { SeedProject } from './types';

export type { SeedMessage, SeedProject, SeedVersion } from './types';

/**
 * Seed fixtures (blueprint v4.1 §6-M1, M4 rework).
 *
 * Two projects are copied into every workspace by `ensureSeedProjects`:
 *
 *   1. `crewboard` — the M4 showcase app. It is **not** hand-authored: it is the
 *      output of the real generation pipeline, baked by `scripts/m4-bake-seed.mjs`
 *      from `docs/evidence/m4-seed.log.snapshot.json` (see `src/lib/seed/crewboard.ts`
 *      for the run ids, the model and the two prompts). Its version chain carries
 *      `source: 'ai'` on the two generated snapshots and the real stored step
 *      events, so the Activity Card and the diff panel show what actually happened.
 *   2. `crash-lab`  — hand-authored fixture whose preview throws a GENUINE runtime
 *      TypeError, so Console / Issue Report capture can be verified without faking
 *      an error message.
 *
 * Both snapshots pass `validateProjectFiles`, i.e. they obey exactly the rules a
 * user's manual save must obey. `ensureSeedProjects` re-checks that on every call.
 */

/** The seed a fresh workspace opens on (the showcase, not the broken one). */
export const DEFAULT_SEED_KEY = 'crewboard';

/** System message shown at the top of the crash fixture's conversation. */
const CRASH_NOTE =
  'Seed fixture · Crash Lab is a hand-authored project that ships with the demo. Its preview ' +
  'really throws a TypeError, so the Console panel and the Issue Report can be verified without ' +
  'faking an error message. Any prompt you send here produces a normal generated version next to it.';

/* ------------------------------------------------------------------------- *
 * Seed 1 — Crash Lab (hand-authored runtime-error fixture)
 *
 * Declared first: `SEED_PROJECTS` below reads `CRASH_FILES` at module load, and a
 * `const` used before its declaration would throw at runtime.
 * ------------------------------------------------------------------------- */

const CRASH_INDEX = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Crash Lab — saved beans widget</title>
    <link rel="stylesheet" href="styles.css" />
  </head>
  <body>
    <main class="shell">
      <p class="eyebrow">Runtime failure fixture</p>
      <h1>Saved beans</h1>
      <p class="lede">
        The panel below never finishes loading. <code>app.js</code> wires the cart
        toggle to an element that this markup does not contain, so the script throws
        a real <code>TypeError</code> the moment it runs — exactly the kind of
        failure the Console and Issue Report panels exist to surface.
      </p>

      <section class="panel">
        <div class="row">
          <span>Cart</span>
          <span id="cart-count" class="badge">0</span>
        </div>
        <!-- Intentionally absent: #cart-toggle -->
        <button class="ghost" type="button">Open cart</button>
      </section>

      <p class="hint">Nothing here is faked: open the Console tab to read the real error.</p>
    </main>

    <script src="app.js"></script>
  </body>
</html>
`;

const CRASH_CSS = `:root {
  --paper: #f7f7f5;
  --card: #ffffff;
  --ink: #1f2421;
  --muted: #6b7280;
  --danger: #b42318;
  --border: #e5e7eb;
  --accent: #4f6bff;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font-family: ui-sans-serif, system-ui, "Segoe UI", sans-serif;
  line-height: 1.55;
}

.shell { max-width: 640px; margin: 0 auto; padding: 48px 26px; display: grid; gap: 16px; }

.eyebrow {
  margin: 0;
  font-size: 11px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--danger);
}

h1 { margin: 0; font-family: Georgia, serif; font-size: 34px; letter-spacing: -0.02em; }

.lede { margin: 0; color: var(--muted); font-size: 15px; }
.lede code { font-family: ui-monospace, Menlo, monospace; font-size: 13px; color: var(--ink); }

.panel {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 18px 20px;
  display: grid;
  gap: 14px;
}

.row { display: flex; align-items: center; justify-content: space-between; font-size: 14px; }

.badge {
  min-width: 26px;
  text-align: center;
  border-radius: 999px;
  background: #ebf0ff;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  padding: 2px 8px;
}

.ghost {
  justify-self: start;
  border: 1px solid var(--border);
  background: #fff;
  border-radius: 999px;
  padding: 9px 16px;
  font-size: 14px;
  cursor: pointer;
}

.hint { margin: 0; font-size: 12px; color: var(--muted); }
`;

const CRASH_JS = `// Crash Lab fixture (blueprint v4.1 §6-M1).
// The #cart-toggle element is deliberately missing from index.html, so this
// initialiser throws a genuine TypeError at runtime. Nothing is pre-scripted:
// the message, stack and line number below are produced by the JavaScript engine
// and captured by the preview Runtime Bridge.
const STORAGE_KEY = 'crashlab:saved';

function readSaved() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
  } catch {
    return [];
  }
}

function initCart() {
  // Throws: Cannot read properties of null (reading 'addEventListener')
  const toggle = document.querySelector('#cart-toggle');
  toggle.addEventListener('click', () => {
    document.body.classList.toggle('cart-open');
  });

  const count = document.querySelector('#cart-count');
  count.textContent = String(readSaved().length);
}

document.addEventListener('DOMContentLoaded', initCart);
`;

const CRASH_FILES: Record<string, string> = {
  'index.html': CRASH_INDEX,
  'styles.css': CRASH_CSS,
  'app.js': CRASH_JS,
};

/* ------------------------------------------------------------------------- *
 * Seed list — showcase first (that is what a fresh workspace opens on)
 * ------------------------------------------------------------------------- */

export const SEED_PROJECTS: SeedProject[] = [
  CREWBOARD_SEED,
  {
    seedKey: 'crash-lab',
    title: 'Crash Lab — runtime error fixture',
    mode: 'engineer',
    versions: [
      {
        number: 1,
        source: 'seed',
        label: 'Saved beans widget (broken on purpose)',
        prompt: 'Add a saved-beans cart panel.',
        files: CRASH_FILES,
        summary: { added: ['index.html', 'styles.css', 'app.js'], modified: [], removed: [] },
      },
    ],
    messages: [
      {
        role: 'system',
        agent: null,
        content: CRASH_NOTE,
        events: [],
        versionNumber: null,
      },
      {
        role: 'user',
        agent: null,
        content: 'Add a saved-beans cart panel to the shop page.',
        events: [],
        versionNumber: null,
      },
      {
        role: 'assistant',
        agent: 'Alex',
        content:
          'Wired the cart counter into app.js. The panel is intentionally broken: index.html has no ' +
          '#cart-toggle element, so the preview throws a real TypeError. Use the Console panel to read it.',
        events: [
          { type: 'agent.switch', agent: 'Alex', role: 'Engineer' },
          { type: 'file.start', path: 'index.html' },
          { type: 'file.end', path: 'index.html' },
          { type: 'file.start', path: 'app.js' },
          { type: 'file.end', path: 'app.js' },
          { type: 'version.created', number: 1, source: 'seed' },
        ],
        versionNumber: 1,
      },
    ],
  },
];

/** Title + mode used when the user creates an empty project (POST /api/projects). */
export const STARTER_FILES: Record<string, string> = {
  'index.html': `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>New project</title>
  </head>
  <body>
    <main style="font-family: ui-sans-serif, system-ui; padding: 48px; color: #1f2421">
      <h1 style="font-family: Georgia, serif; letter-spacing: -0.02em">Start here.</h1>
      <p style="color: #6b7280">
        This is an empty project scaffold. Ask the team for a change, or edit
        <code>index.html</code> in the Code panel and press Save.
      </p>
    </main>
  </body>
</html>
`,
};

