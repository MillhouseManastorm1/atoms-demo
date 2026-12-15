import type { RunEvent } from '@/lib/types';

/**
 * Seed project fixtures (blueprint v4.1 §6-M1: "Seed 项目内容可用静态精品 fixture").
 *
 * Two projects are copied into every workspace:
 *   1. `lumen-roasters` — a curated, fully working static app (2 versions, so the
 *      version history and the real diff are non-trivial out of the box);
 *   2. `crash-lab`      — a fixture whose preview throws a GENUINE runtime
 *      TypeError, so Console / Issue Report capture can be verified without
 *      faking an error message.
 *
 * Both snapshots pass `validateProjectFiles`, i.e. they obey exactly the rules a
 * user's manual save must obey.
 */

export type SeedVersion = {
  number: number;
  source: 'seed';
  label: string;
  prompt: string;
  files: Record<string, string>;
  summary: Record<string, unknown>;
};

export type SeedMessage = {
  role: 'user' | 'assistant' | 'system';
  agent: string | null;
  content: string;
  events: RunEvent[];
  /** Version number this message produced, if any. */
  versionNumber: number | null;
};

export type SeedProject = {
  seedKey: string;
  title: string;
  mode: 'engineer' | 'team';
  versions: SeedVersion[];
  messages: SeedMessage[];
};

const FIXTURE_NOTE =
  'Seed fixture · This project is a curated static snapshot shipped with the demo for milestone M1. ' +
  'Model-generated projects arrive in M4; the run stream you can trigger here is the M0/M1 mock stream.';

/* ------------------------------------------------------------------------- *
 * Seed 1 — Lumen Roasters (working app, two versions)
 * ------------------------------------------------------------------------- */

const LUMEN_INDEX_V1 = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Lumen Roasters — small-batch coffee</title>
    <link rel="stylesheet" href="styles.css" />
  </head>
  <body>
    <header class="site">
      <div class="brand">
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
          <ellipse cx="12" cy="12" rx="7" ry="10" fill="none" stroke="currentColor" stroke-width="1.6" />
          <path d="M12 2c-3 4-3 16 0 20" fill="none" stroke="currentColor" stroke-width="1.2" />
        </svg>
        <span>Lumen Roasters</span>
      </div>
      <nav>
        <a href="#menu">Menu</a>
        <a href="#story">Story</a>
        <a href="#visit">Visit</a>
      </nav>
    </header>

    <main>
      <section class="hero">
        <p class="eyebrow">Small batch · Kigali &amp; Huila</p>
        <h1>Roasted for the <em>quiet</em> hours.</h1>
        <p class="lede">
          Twelve kilos a week, roasted on Tuesdays, rested for five days. Nothing else
          leaves the shop.
        </p>
        <div class="actions">
          <button id="load-menu" class="primary" type="button">Load this week's menu</button>
          <a class="ghost" href="#story">Read our story</a>
        </div>
      </section>

      <section id="menu" class="card" hidden>
        <div class="card-head">
          <h2>This week</h2>
          <span id="menu-status" class="status">idle</span>
        </div>
        <ul id="menu-list" class="menu-list"></ul>
      </section>

      <section id="story" class="card">
        <h2>Story</h2>
        <p>
          We started with a 1kg sample roaster on a balcony in 2019. Today the shop runs
          a 12kg drum and still cups every roast before it goes on the shelf.
        </p>
      </section>
    </main>

    <footer id="visit" class="site-footer">
      <p>14 Kiln Lane · Open Wednesday to Sunday, 7am – 4pm</p>
      <p class="muted">No online store. Walk in, smell the roaster, take a bag home.</p>
    </footer>

    <script src="app.js"></script>
  </body>
</html>
`;

const LUMEN_CSS_V1 = `:root {
  --paper: #f7f7f5;
  --card: #ffffff;
  --ink: #1f2421;
  --muted: #6b7280;
  --accent: #4f6bff;
  --border: #e5e7eb;
  --radius: 18px;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  line-height: 1.55;
}

.site {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 20px 28px;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.brand svg { color: var(--accent); }

nav { display: flex; gap: 18px; }
nav a { color: var(--muted); text-decoration: none; font-size: 14px; }
nav a:hover { color: var(--ink); }

main {
  max-width: 880px;
  margin: 0 auto;
  padding: 8px 28px 64px;
  display: grid;
  gap: 22px;
}

.hero { padding: 40px 0 12px; }

.eyebrow {
  margin: 0 0 12px;
  font-size: 12px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--muted);
}

h1 {
  font-family: Georgia, "Times New Roman", serif;
  font-size: clamp(34px, 5vw, 54px);
  line-height: 1.08;
  margin: 0 0 16px;
  letter-spacing: -0.02em;
}

h1 em { color: var(--accent); font-style: italic; }

.lede { max-width: 46ch; color: var(--muted); margin: 0 0 24px; }

.actions { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }

.primary {
  appearance: none;
  border: 0;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font-size: 15px;
  font-weight: 600;
  padding: 12px 22px;
  cursor: pointer;
}

.primary:hover { filter: brightness(0.96); }
.primary:disabled { opacity: 0.6; cursor: progress; }

.ghost { color: var(--ink); text-decoration: none; font-size: 15px; border-bottom: 1px solid var(--border); }

.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 20px 22px;
}

.card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.card h2 { font-size: 16px; margin: 0 0 10px; }

.status {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: var(--muted);
}

.menu-list { list-style: none; margin: 14px 0 0; padding: 0; display: grid; gap: 10px; }

.menu-list li {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
  font-size: 14px;
}

.menu-list .origin { color: var(--muted); font-size: 12px; }
.menu-list .price { font-variant-numeric: tabular-nums; color: var(--accent); font-weight: 600; }

.site-footer {
  border-top: 1px solid var(--border);
  padding: 22px 28px 40px;
  text-align: center;
  font-size: 13px;
  color: var(--muted);
}

.muted { color: var(--muted); }
`;

const LUMEN_JS_V1 = `// Lumen Roasters — menu loader.
// Small, real DOM code: fetch-free, no external asset, storage-backed.
const MENU = [
  { name: 'Kigali Nyamasheke', origin: 'Rwanda · washed', price: '$21' },
  { name: 'Huila El Vergel', origin: 'Colombia · washed', price: '$19' },
  { name: 'Yirgacheffe Konga', origin: 'Ethiopia · natural', price: '$23' },
];

const STORAGE_KEY = 'lumen:menu:loaded';

function renderMenu() {
  const list = document.querySelector('#menu-list');
  list.innerHTML = '';
  for (const bean of MENU) {
    const item = document.createElement('li');
    const left = document.createElement('span');
    left.className = 'name';
    left.textContent = bean.name;
    const origin = document.createElement('span');
    origin.className = 'origin';
    origin.textContent = bean.origin;
    const price = document.createElement('span');
    price.className = 'price';
    price.textContent = bean.price;
    item.append(left, origin, price);
    list.append(item);
  }
}

const button = document.querySelector('#load-menu');
const section = document.querySelector('#menu');
const status = document.querySelector('#menu-status');

button.addEventListener('click', () => {
  button.disabled = true;
  status.textContent = 'loading…';
  window.setTimeout(() => {
    renderMenu();
    section.hidden = false;
    status.textContent = MENU.length + ' beans';
    button.disabled = false;
    button.textContent = 'Refresh menu';
    localStorage.setItem(STORAGE_KEY, new Date().toISOString());
  }, 350);
});

if (localStorage.getItem(STORAGE_KEY)) {
  status.textContent = 'cached';
}
`;

const LUMEN_INDEX_V2 = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Lumen Roasters — small-batch coffee</title>
    <link rel="stylesheet" href="styles.css" />
  </head>
  <body>
    <header class="site">
      <div class="brand">
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
          <ellipse cx="12" cy="12" rx="7" ry="10" fill="none" stroke="currentColor" stroke-width="1.6" />
          <path d="M12 2c-3 4-3 16 0 20" fill="none" stroke="currentColor" stroke-width="1.2" />
        </svg>
        <span>Lumen Roasters</span>
      </div>
      <nav>
        <a href="#menu">Menu</a>
        <a href="#notes">Notes</a>
        <a href="#story">Story</a>
        <a href="#visit">Visit</a>
      </nav>
    </header>

    <main>
      <section class="hero">
        <p class="eyebrow">Small batch · Kigali &amp; Huila</p>
        <h1>Roasted for the <em>quiet</em> hours.</h1>
        <p class="lede">
          Twelve kilos a week, roasted on Tuesdays, rested for five days. Nothing else
          leaves the shop.
        </p>
        <div class="actions">
          <button id="load-menu" class="primary" type="button">Load this week's menu</button>
          <a class="ghost" href="#story">Read our story</a>
        </div>
      </section>

      <section id="menu" class="card" hidden>
        <div class="card-head">
          <h2>This week</h2>
          <span id="menu-status" class="status">idle</span>
        </div>
        <ul id="menu-list" class="menu-list"></ul>
      </section>

      <section id="notes" class="card">
        <h2>Tasting notes</h2>
        <div class="notes-grid">
          <article class="note">
            <h3>Stone fruit</h3>
            <p>Peach skin and apricot, the backbone of every washed lot we buy.</p>
          </article>
          <article class="note">
            <h3>Brown sugar</h3>
            <p>Longer development in the drum, never past first crack plus ninety.</p>
          </article>
          <article class="note">
            <h3>Black tea</h3>
            <p>What we look for in the finish — clean, drying, never papery.</p>
          </article>
        </div>
      </section>

      <section id="story" class="card">
        <h2>Story</h2>
        <p>
          We started with a 1kg sample roaster on a balcony in 2019. Today the shop runs
          a 12kg drum and still cups every roast before it goes on the shelf.
        </p>
      </section>
    </main>

    <footer id="visit" class="site-footer">
      <p>14 Kiln Lane · Open Wednesday to Sunday, 7am – 4pm</p>
      <p class="muted">No online store. Walk in, smell the roaster, take a bag home.</p>
    </footer>

    <script src="app.js"></script>
  </body>
</html>
`;

const LUMEN_CSS_V2 = `${LUMEN_CSS_V1}
.notes-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
  margin-top: 12px;
}

.note {
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 14px 16px;
  background: linear-gradient(180deg, #fbfbfa, #ffffff);
}

.note h3 { margin: 0 0 6px; font-size: 14px; color: var(--accent); }
.note p { margin: 0; font-size: 13px; color: var(--muted); }

.menu-list li.favourite { border-color: var(--accent); }
.menu-list button.fav {
  border: 0;
  background: none;
  color: var(--muted);
  cursor: pointer;
  font-size: 13px;
}
.menu-list button.fav[aria-pressed="true"] { color: var(--accent); }
`;

const LUMEN_JS_V2 = `// Lumen Roasters — menu loader with favourites (v2).
// The favourites list lives in localStorage, which inside the M1 preview is the
// parent-provided virtual storage proxy (§4.3): no shared origin, no SecurityError.
const MENU = [
  { name: 'Kigali Nyamasheke', origin: 'Rwanda · washed', price: '$21' },
  { name: 'Huila El Vergel', origin: 'Colombia · washed', price: '$19' },
  { name: 'Yirgacheffe Konga', origin: 'Ethiopia · natural', price: '$23' },
  { name: 'Sumatra Lintong', origin: 'Indonesia · wet-hulled', price: '$20' },
];

const STORAGE_KEY = 'lumen:menu:loaded';
const FAV_KEY = 'lumen:favourites';

function readFavourites() {
  try {
    return JSON.parse(localStorage.getItem(FAV_KEY) || '[]');
  } catch {
    return [];
  }
}

function writeFavourites(list) {
  localStorage.setItem(FAV_KEY, JSON.stringify(list));
}

function renderMenu() {
  const favourites = readFavourites();
  const list = document.querySelector('#menu-list');
  list.innerHTML = '';
  for (const bean of MENU) {
    const item = document.createElement('li');
    if (favourites.includes(bean.name)) item.classList.add('favourite');

    const left = document.createElement('span');
    left.className = 'name';
    left.textContent = bean.name;
    const origin = document.createElement('span');
    origin.className = 'origin';
    origin.textContent = bean.origin;

    const fav = document.createElement('button');
    fav.type = 'button';
    fav.className = 'fav';
    fav.textContent = favourites.includes(bean.name) ? '★' : '☆';
    fav.setAttribute('aria-pressed', String(favourites.includes(bean.name)));
    fav.addEventListener('click', () => {
      const next = readFavourites();
      const index = next.indexOf(bean.name);
      if (index >= 0) next.splice(index, 1);
      else next.push(bean.name);
      writeFavourites(next);
      renderMenu();
    });

    const price = document.createElement('span');
    price.className = 'price';
    price.textContent = bean.price;
    item.append(left, origin, fav, price);
    list.append(item);
  }
  return favourites.length;
}

const button = document.querySelector('#load-menu');
const section = document.querySelector('#menu');
const status = document.querySelector('#menu-status');

button.addEventListener('click', () => {
  button.disabled = true;
  status.textContent = 'loading…';
  window.setTimeout(() => {
    const favouriteCount = renderMenu();
    section.hidden = false;
    status.textContent = MENU.length + ' beans · ' + favouriteCount + ' saved';
    button.disabled = false;
    button.textContent = 'Refresh menu';
    localStorage.setItem(STORAGE_KEY, new Date().toISOString());
  }, 350);
});

if (localStorage.getItem(STORAGE_KEY)) {
  status.textContent = 'cached';
}
`;

const LUMEN_V1_FILES: Record<string, string> = {
  'index.html': LUMEN_INDEX_V1,
  'styles.css': LUMEN_CSS_V1,
  'app.js': LUMEN_JS_V1,
};

const LUMEN_V2_FILES: Record<string, string> = {
  'index.html': LUMEN_INDEX_V2,
  'styles.css': LUMEN_CSS_V2,
  'app.js': LUMEN_JS_V2,
};

/* ------------------------------------------------------------------------- *
 * Seed 2 — Crash Lab (genuine runtime TypeError)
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
 * Fixture export
 * ------------------------------------------------------------------------- */

export const SEED_PROJECTS: SeedProject[] = [
  {
    seedKey: 'lumen-roasters',
    title: 'Lumen Roasters',
    mode: 'engineer',
    versions: [
      {
        number: 1,
        source: 'seed',
        label: 'Landing page scaffold',
        prompt: 'Build a warm one-page site for a small-batch coffee roaster.',
        files: LUMEN_V1_FILES,
        summary: { added: ['index.html', 'styles.css', 'app.js'], modified: [], removed: [] },
      },
      {
        number: 2,
        source: 'seed',
        label: 'Tasting-notes section + favourites',
        prompt: 'Add a tasting-notes section and let people star beans they like.',
        files: LUMEN_V2_FILES,
        summary: {
          added: [],
          modified: ['index.html', 'styles.css', 'app.js'],
          removed: [],
        },
      },
    ],
    messages: [
      {
        role: 'system',
        agent: null,
        content: FIXTURE_NOTE,
        events: [],
        versionNumber: null,
      },
      {
        role: 'user',
        agent: null,
        content: 'Build a warm one-page site for a small-batch coffee roaster. No online store.',
        events: [],
        versionNumber: null,
      },
      {
        role: 'assistant',
        agent: 'Alex',
        content:
          'Shipped a single-page landing built around one hero line and a menu that loads on demand. ' +
          'Everything is inline: no fonts, no CDN, no external images, so it renders under the strict preview CSP.',
        events: [
          { type: 'agent.switch', agent: 'Alex', role: 'Engineer' },
          { type: 'plan', text: 'Hero + on-demand menu + story block.' },
          { type: 'file.start', path: 'index.html' },
          { type: 'file.end', path: 'index.html' },
          { type: 'file.start', path: 'styles.css' },
          { type: 'file.end', path: 'styles.css' },
          { type: 'file.start', path: 'app.js' },
          { type: 'file.end', path: 'app.js' },
          { type: 'version.created', number: 1, source: 'seed' },
        ],
        versionNumber: 1,
      },
      {
        role: 'user',
        agent: null,
        content: 'Add a tasting-notes section and let people star the beans they like.',
        events: [],
        versionNumber: null,
      },
      {
        role: 'assistant',
        agent: 'Alex',
        content:
          'Added three tasting notes under the hero and a favourites toggle on each menu row. ' +
          'Favourites persist through the preview storage bridge, so they survive a reload of the panel.',
        events: [
          { type: 'agent.switch', agent: 'Alex', role: 'Engineer' },
          { type: 'file.start', path: 'index.html' },
          { type: 'file.end', path: 'index.html' },
          { type: 'file.start', path: 'styles.css' },
          { type: 'file.end', path: 'styles.css' },
          { type: 'file.start', path: 'app.js' },
          { type: 'file.end', path: 'app.js' },
          { type: 'version.created', number: 2, source: 'seed' },
        ],
        versionNumber: 2,
      },
    ],
  },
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
        content: FIXTURE_NOTE,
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
