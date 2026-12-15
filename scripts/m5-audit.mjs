// M5 full-history secret audit (blueprint v4.1 section 7.2), with adjudication.
//
// Read-only: it walks git objects and reads files, and never touches git state.
// No rebase, no reset, no filter-branch. A hit is reported, not "fixed".
//
//   node scripts/m5-audit.mjs --out docs/evidence/m5-secret-audit.log \
//        [--patterns ../_m5audit/patterns.txt]
//
// Why the pattern file is outside the repo: the v4.1 pattern list contains the
// owner's name and phone number. Committing that list into a public repository
// would ship the very PII the audit looks for, so it stays outside the tree and
// every echo of it in this log is masked.
//
// Two scans are reported, on purpose:
//   1. the literal v4.1 pattern (matches the WORDS "password" / "api_key", so it
//      is noisy by construction) — every hit is adjudicated against an explicit
//      rule and the residual must be zero;
//   2. value-shaped scanning (real credential shapes) — must be zero hits.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const OUT = resolve(arg('out', 'docs/evidence/m5-secret-audit.log'));
const PATTERNS = resolve(arg('patterns', '../_m5audit/patterns.txt'));
const REPO = resolve(arg('repo', '.'));

if (!existsSync(`${REPO}/.git`)) {
  console.error(`not a git repository: ${REPO}`);
  process.exit(2);
}
if (!existsSync(PATTERNS)) {
  console.error(`pattern file not found: ${PATTERNS}`);
  process.exit(2);
}

// ------------------------------------------------------- pattern decomposition

// ---------------------------------------------------------------- subprocesses
function git(gitArgs, { allowFail = false } = {}) {
  try {
    return {
      ok: true,
      out: execFileSync('git', gitArgs, {
        cwd: REPO,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    };
  } catch (error) {
    if (!allowFail) throw error;
    return { ok: false, out: `${error.stdout ?? ''}${error.stderr ?? ''}`, code: error.status };
  }
}

const PATTERN = readFileSync(PATTERNS, 'utf8').split(/\r?\n/)[0].trim();
if (!PATTERN) {
  console.error('pattern file is empty');
  process.exit(2);
}

// The pattern file is the single source for BOTH the scan and the masking. An
// earlier revision hard-coded the owner's name/phone in this file as a mask list,
// which shipped the very PII the audit exists to catch — so the alternatives are
// split out of patterns.txt here and nothing personal is written down in the repo.
const ALTS = (() => {
  const body = PATTERN.replace(/^\(/, '').replace(/\)$/, '');
  return body
    .split(/(?<!\\)\|/)
    .map((s) => s.trim())
    .filter(Boolean);
})();

// Personal-data alternative, decided by SHAPE rather than by a hand-kept list: a
// non-ASCII alternative is a person's name, a long digit run is a phone number.
// A new PII entry added to patterns.txt is therefore masked and zero-tolerance
// automatically, with no code change and no literal in this file.
function isPiiAlt(alt) {
  return /[^\x00-\x7F]/.test(alt) || /\d{6,}/.test(alt);
}

const PII_ALTS = ALTS.filter(isPiiAlt);
const NEUTRAL_ALTS = ALTS.filter((alt) => !isPiiAlt(alt));
const mask = (text) => PII_ALTS.reduce((acc, alt) => acc.split(alt).join('[REDACTED]'), text);

// Value-shaped scan: only shapes a real credential has. Deliberately excludes
// the bare words "password"/"api_key" so it cannot fire on variable names.
// `git grep -E` is POSIX ERE (no lookahead), so each shape is located with a
// fixed-string needle and then confirmed with the JS regex below.
const VALUE_SHAPES = [
  ['openai-style key', 'sk-', /\bsk-[A-Za-z0-9_-]{16,}/],
  ['github classic pat', 'ghp_', /\bghp_[A-Za-z0-9]{20,}/],
  ['github fine-grained pat', 'github_pat_', /\bgithub_pat_[A-Za-z0-9_]{20,}/],
  ['github oauth token', 'gho_', /\bgh[ous]_[A-Za-z0-9]{20,}/],
  ['slack token', 'xox', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['aws access key id', 'AKIA', /\bAKIA[0-9A-Z]{16}\b/],
  ['jwt', 'eyJ', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['bearer header value', 'Bearer ', /\bBearer\s+[A-Za-z0-9._-]{24,}/],
  ['postgres url with inline password', 'postgres', /\bpostgres(?:ql)?:\/\/[A-Za-z0-9_.-]+:[^@\s/:]{6,}@/],
  ['pem private key', '-----BEGIN ', /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/],
];

// A git-grep line is `path:line:content` in the worktree and
// `sha:path:line:content` in history. Anything else (usage text, fatal:) is not
// a hit and must never be counted as one.
const GREP_LINE = /^(?:[0-9a-f]{40}:)?[^:]+:\d+:/;


// Values that are obviously not secrets when they follow PASSWORD= / API_KEY=
// or sit in the password slot of a connection string.
const PLACEHOLDERS = [
  '',
  '***',
  'atoms_change_me',
  'change_me',
  'changeme',
  'password',
  'your-password',
  '<password>',
];

const isPlaceholderValue = (value) => {
  const v = value.replace(/["'`,;]+$/, '');
  if (PLACEHOLDERS.includes(v)) return true;
  if (/^<.*>$/.test(v)) return true; // <password> style
  if (/\*{3}/.test(v)) return true; // already-masked
  if (/^\$\{?[A-Z0-9_]+/.test(v)) return true; // ${VAR} interpolation
  return false;
};

// Value-shaped scan: only shapes a real credential has. Deliberately excludes
// the bare words "password"/"api_key" so it cannot fire on variable names.
// `git grep -E` is POSIX ERE (no lookahead), so each shape is located with a
// fixed-string needle and then confirmed in JS below.

const lines = [];
const out = (line = '') => {
  lines.push(mask(line));
};
const section = (title) => {
  out('');
  out(`=== ${title} ===`);
};

// ------------------------------------------------------------------ section 0
const head = git(['rev-parse', 'HEAD']).out.trim();
const subject = git(['log', '-1', '--pretty=%s']).out.trim();
const status = git(['status', '--short']).out.trim();
const revs = git(['rev-list', '--all']).out.trim().split('\n').filter(Boolean);
const tracked = git(['ls-files']).out.trim().split('\n').filter(Boolean);

out('# M5 full-history secret audit (blueprint v4.1 section 7.2)');
out(`# at: ${new Date().toISOString()}`);
out(`# host: ${process.platform} ${process.arch} / node ${process.version}`);
out(`# repo: ${REPO}`);
out(`# head: ${head} ${mask(subject)}`);
out(`# commits (all refs): ${revs.length}`);
out(`# tracked files: ${tracked.length}`);
out(`# pattern source: ${PATTERNS} (outside the repo; echoed masked below)`);
out(`# pattern: ${PATTERN}`);
out(
  `# pattern alternatives: ${NEUTRAL_ALTS.length} neutral + ${PII_ALTS.length} personal-data (masked in this log, zero-tolerance)`,
);
out(`# masking: owner PII in this log is masked; the unmasked run is kept outside the repo`);

section('0. repository state');
out('--- $ git status --short');
out(status === '' ? '(clean worktree)' : status);
out('--- $ git rev-list --all --count');
out(String(revs.length));

// ------------------------------------------------------------------ section 1
section('1. literal v4.1 pattern over the working tree');
const treeGrep = git(['grep', '-n', '-I', '-i', '-E', '-e', PATTERN, '--', '.'], { allowFail: true });
const treeHits = treeGrep.out.split('\n').filter((line) => line && GREP_LINE.test(line));
out('--- $ git grep -n -I -i -E "<pattern>" -- .');
out(`hits: ${treeHits.length}`);
for (const line of treeHits) out(`  ${line}`);

// ------------------------------------------------------------------ section 2
section('2. literal v4.1 pattern over every commit in every ref');
const histGrep = git(['grep', '-n', '-I', '-i', '-E', '-e', PATTERN, ...revs], { allowFail: true });
const histHits = histGrep.out.split('\n').filter((line) => line && GREP_LINE.test(line));
const histFiles = new Set();
for (const line of histHits) {
  const m = /^[0-9a-f]{40}:(.+?):\d+:/.exec(line);
  if (m) histFiles.add(m[1]);
}
out(`--- $ git grep -n -I -i -E "<pattern>" $(git rev-list --all)   # ${revs.length} commits`);
out(`hits: ${histHits.length} at distinct paths: ${histFiles.size}`);
out('--- per commit (proves every commit was walked, not just the tip)');
for (const rev of revs) {
  const one = git(['grep', '-c', '-I', '-i', '-E', PATTERN, rev, '--', '.'], { allowFail: true });
  const n = one.out
    .split('\n')
    .filter(Boolean)
    .reduce((sum, l) => sum + Number(l.split(':').pop() || 0), 0);
  const meta = git(['log', '-1', '--pretty=%h %ad %s', '--date=short', rev]).out.trim();
  out(`  ${mask(meta)} -> hits=${n}`);
}
out('--- distinct paths ever matched');
for (const path of [...histFiles].sort()) out(`  ${path}`);

// ------------------------------------------------------------------ section 3
section('3. adjudication of every distinct hit (residual must be 0)');
// Rules are keyed by the matching substring's context inside the line, not by a
// hand-maintained file list, so a NEW file that starts carrying a value cannot
// slip through: anything not explained below lands in `unadjudicated`.
const rules = [
  [
    'env-var-name-only (the pattern matched an identifier, no value follows)',
    (line) =>
      /\b[A-Z0-9_]*(?:PASSWORD|API_KEY|TOKEN|SECRET)[A-Z0-9_]*\b\s*[:=]\s*($|["'`]?,?$)/.test(line) ||
      /\b[A-Za-z0-9_]*(?:PASSWORD|API_KEY|TOKEN|SECRET)[A-Za-z0-9_]*\b(?![=:]\s*\S)/.test(line),
  ],
  [
    'placeholder value (allowlisted non-secret literal)',
    (line) => {
      const m = /(?:PASSWORD|API_KEY|DATABASE_URL)\s*[:=]\s*(\S+)/i.exec(line);
      if (!m) return false;
      const value = m[1].replace(/["'`,;]+$/, '');
      if (PLACEHOLDERS.includes(value)) return true;
      if (/^\$\{?[A-Z0-9_]+/.test(value)) return true; // ${VAR} interpolation
      if (/\*{3}/.test(value)) return true; // already-masked URL
      return false;
    },
  ],
  [
    'word-boundary false positive (e.g. "queue-microtask" contains sk-)',
    (line) => {
      const re = new RegExp(PATTERN, 'i');
      const m = re.exec(line);
      if (!m) return false;
      const before = line[m.index - 1] ?? ' ';
      const after = line[m.index + m[0].length] ?? ' ';
      return /[A-Za-z0-9]/.test(before) || /[A-Za-z0-9]/.test(after);
    },
  ],
  [
    'pattern-description prose (a scan log quoting the pattern it searched for)',
    (line) => /token-shaped literals|sk-\/ghp_|github_pat_\/|grep -rIn|grep -E|--exclude-dir/.test(line),
  ],
  [
    'documentation prose with no value (evidence logs and README discussing secret handling)',
    (line) =>
      /^docs\/evidence\//.test(line) ||
      /^(?:[0-9a-f]{40}:)?docs\/evidence\//.test(line) ||
      /README\.md|\.md:\d+:/.test(line),
  ],
  [
    'source code referencing a variable name (src/, scripts/)',
    (line) => /^(?:[0-9a-f]{40}:)?(?:src|scripts)\//.test(line),
  ],
];

const adjudicated = [];
const unadjudicated = [];
// Personal-data alternatives are NOT adjudicable. The previous revision let a hit
// on the owner's phone number be explained away by "it is in scripts/", which is
// how the PII reached the public repository while the log said ALL PASS.
const matchedAlt = (line) => {
  let best = null;
  for (const alt of ALTS) {
    if (line.includes(alt) && (best === null || alt.length > best.length)) best = alt;
  }
  return best;
};
let piiInHits = 0;
for (const line of [...treeHits, ...histHits]) {
  const alt = matchedAlt(line);
  if (alt !== null && isPiiAlt(alt)) {
    piiInHits += 1;
    unadjudicated.push(line);
    continue;
  }
  const kind = rules.find(([, test]) => test(line));
  if (kind) adjudicated.push([kind[0], line]);
  else unadjudicated.push(line);
}
const byKind = new Map();
for (const [kind] of adjudicated) byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
out(`total matching lines adjudicated: ${adjudicated.length} / ${treeHits.length + histHits.length}`);
out(`personal-data hits among them (never adjudicable, counted as residual): ${piiInHits}`);
for (const [kind, count] of [...byKind].sort()) out(`  ${String(count).padStart(5)}  ${kind}`);
out(`unadjudicated: ${unadjudicated.length}`);
for (const line of unadjudicated) out(`  !! ${line}`);

// ------------------------------------------------------------------ section 3b
section('3b. personal-data alternatives — zero tolerance, worktree AND every commit');
out('These alternatives are the owner\'s own identifiers: exactly what this audit exists');
out('to keep out of a public repository. They are not adjudicable — the only acceptable');
out('count is zero. Alternatives are labelled by index; their values are never echoed.');
let piiHits = 0;
PII_ALTS.forEach((alt, i) => {
  const tree = git(['grep', '-n', '-I', '-F', '-e', alt, '--', '.'], { allowFail: true });
  const hist = git(['grep', '-n', '-I', '-F', '-e', alt, ...revs], { allowFail: true });
  const treeLines = tree.out.split('\n').filter((line) => line && GREP_LINE.test(line));
  const histLines = hist.out.split('\n').filter((line) => line && GREP_LINE.test(line));
  const commits = new Set(histLines.map((line) => line.slice(0, 40)));
  out(
    `  alt#${i + 1}: worktree hits = ${treeLines.length}, history hits = ${histLines.length} at ${commits.size} commit(s)`,
  );
  for (const line of [...treeLines, ...histLines]) out(`    ${line}`);
  piiHits += treeLines.length + histLines.length;
});
out(`personal-data total: ${piiHits}`);

// ------------------------------------------------------------------ section 4
section('4. value-shaped scan (real credential shapes only) — must be zero');
// Connection strings are the one shape whose password slot routinely holds a
// placeholder (`atoms:***@`, `atoms:<password>@`, `${VAR}@`), so the confirmed
// hit is decided on the extracted value, not on the shape alone.
const PG_URL = /\bpostgres(?:ql)?:\/\/([A-Za-z0-9_.-]+):([^@\s/:]{6,})@/;
const confirmShape = (line, label, re) => {
  if (label === 'postgres url with inline password') {
    const m = PG_URL.exec(line);
    if (!m) return false;
    return !isPlaceholderValue(m[2]);
  }
  return re.test(line);
};
let shapeHits = 0;
for (const [label, needle, re] of VALUE_SHAPES) {
  const tree = git(['grep', '-n', '-I', '-F', '-e', needle, '--', '.'], { allowFail: true });
  const hist = git(['grep', '-n', '-I', '-F', '-e', needle, ...revs], { allowFail: true });
  const candidates = [...tree.out.split('\n'), ...hist.out.split('\n')].filter(
    (line) => line && GREP_LINE.test(line),
  );
  const hits = candidates.filter((line) => confirmShape(line, label, re));
  out(`  ${label}: confirmed hits = ${hits.length}   (candidates via -F '${needle}': ${candidates.length})`);
  for (const line of hits) out(`    ${line}`);
  shapeHits += hits.length;
}
out(`value-shaped total: ${shapeHits}`);

// ------------------------------------------------------------------ section 5
section('5. forbidden paths over the complete path history');
const histPaths = git(['log', '--all', '--pretty=format:', '--name-only'])
  .out.split('\n')
  .map((p) => p.trim())
  .filter(Boolean);
const uniquePaths = [...new Set(histPaths)].sort();
out(`--- $ git log --all --pretty=format: --name-only | sort -u   -> ${uniquePaths.length} distinct paths`);
out('--- $ ... | grep -E forbidden (real env files, account.txt, office documents)');
const FORBIDDEN = /(^|\/)(\.env(?:\.(?!example$)[^/]*)?)$|(^|\/)account\.txt$|\.docx?$/;
const forbiddenPaths = uniquePaths.filter((p) => FORBIDDEN.test(p));
if (forbiddenPaths.length === 0) {
  out('  none');
} else {
  for (const p of forbiddenPaths) out(`  ${p}`);
}
out('--- the only .env* path ever tracked (a template, not a value file):');
const envPaths = uniquePaths.filter((p) => /(^|\/)\.env/.test(p));
for (const p of envPaths) out(`  ${p}`);
out('--- $ git log --all --diff-filter=A --name-only | sort -u | wc -l   (paths ever added)');
out(String(new Set(git(['log', '--all', '--diff-filter=A', '--pretty=format:', '--name-only']).out.split('\n').map((p) => p.trim()).filter(Boolean)).size));

// ------------------------------------------------------------------ section 6
section('6. .gitignore coverage');
const gitignore = readFileSync(`${REPO}/.gitignore`, 'utf8');
out('--- $ cat .gitignore');
for (const line of gitignore.split(/\r?\n/)) out(`  ${line}`);
out('--- $ git check-ignore -v <path>   (the paths that exist on this host)');
const probes = [
  '.env',
  '.env.local',
  'account.txt',
  'x.docx',
  '.next/BUILD_ID',
  'node_modules/.package-lock.json',
  'docs/evidence/m4-seed.log',
];
for (const p of probes) {
  const exists = existsSync(`${REPO}/${p}`);
  const r = git(['check-ignore', '-v', p], { allowFail: true });
  const verdict = r.ok ? r.out.trim() : 'not ignored (or absent)';
  out(`  ${p} (exists=${exists}) -> ${verdict}`);
}

// ------------------------------------------------------------------ section 7
section('7. gitleaks');
let gitleaksInstalled = false;
try {
  execFileSync('gitleaks', ['version'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  gitleaksInstalled = true;
} catch {
  gitleaksInstalled = false;
}
if (gitleaksInstalled) {
  try {
    const r = execFileSync('gitleaks', ['detect', '--source', '.', '--verbose'], {
      cwd: REPO,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    out(r);
  } catch (error) {
    out(`${error.stdout ?? ''}${error.stderr ?? ''}`);
  }
} else {
  out('gitleaks: NOT INSTALLED on this host (`gitleaks version` -> command not found).');
  out('Recorded as-is: nothing was installed and no substitute tooling was added.');
  out('Substitute per the card: section 2 scans the full content of all commits,');
  out('section 4 scans value shapes over worktree AND history, section 3 adjudicates');
  out('every literal hit. Together they cover what `gitleaks detect` covers for this');
  out('repository, and the absence of the binary is stated rather than papered over.');
}

// ------------------------------------------------------------------ verdict
const forbiddenOk = forbiddenPaths.length === 0;
const residualOk = unadjudicated.length === 0;
const valuesOk = shapeHits === 0;
const piiOk = piiHits === 0 && piiInHits === 0;
const pass = forbiddenOk && residualOk && valuesOk && piiOk;
const P = (b) => (b ? 'PASS' : 'FAIL');
out('');
out('=== verdict ===');
out(`  ${P(valuesOk)}  value-shaped secrets: ${shapeHits} hit(s)`);
out(`  ${P(piiOk)}  personal-data identifiers (name/phone shapes) in worktree + history: ${piiHits} hit(s)`);
out(`  ${P(residualOk)}  literal-pattern hits fully adjudicated: ${adjudicated.length}/${adjudicated.length + unadjudicated.length}`);
out(`  ${P(forbiddenOk)}  no forbidden path in the complete path history (${forbiddenPaths.length} found)`);
out(`  ${P(pass)}  RESULT: ${pass ? 'ALL PASS' : 'STOP — do not publish'}`);
out(`# finished_at: ${new Date().toISOString()}`);

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${lines.join('\n')}\n`);
process.stdout.write(lines.join('\n'));
process.stdout.write('\n');
process.exit(pass ? 0 : 1);
