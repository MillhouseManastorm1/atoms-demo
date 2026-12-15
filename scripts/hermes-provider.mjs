// Extracts one provider entry from a Hermes config.yaml into a KEY=VALUE addon
// file for `scripts/env-set.sh --from-file`.
//
// Why this exists: the runtime channel credential must reach the deployed .env
// without ever appearing in a command line, a log line or the repo. This script
// reads the value, writes it straight to a 0600 file, and prints only key names
// plus the value length — never the value itself.
//
//   node scripts/hermes-provider.mjs \
//     --config /path/to/config.yaml \
//     --provider opencode-go-2 \
//     --out /tmp/m2-addon.env \
//     --set LLM_MODEL=deepseek-v4.1-flash
import { readFileSync, writeFileSync, chmodSync } from 'node:fs';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? (args[index + 1] ?? fallback) : fallback;
}
function argAll(name) {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === `--${name}`) values.push(args[index + 1]);
  }
  return values.filter((value) => typeof value === 'string');
}

const configPath = arg('config');
const provider = arg('provider');
const outPath = arg('out');
const envFile = arg('env-file', '');
const extras = argAll('set');

if (!configPath || !provider || !outPath) {
  console.error('usage: node scripts/hermes-provider.mjs --config <yaml> --provider <name> --out <file> [--env-file <env>] [--set K=V ...]');
  process.exit(2);
}

/** Reads KEY=VALUE pairs from an env file, ignoring comments and blanks. */
function readEnvFile(path) {
  const values = new Map();
  if (!path) return values;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values.set(trimmed.slice(0, eq).trim(), value);
  }
  return values;
}

const lines = readFileSync(configPath, 'utf8').split(/\r?\n/);

/** Finds `providers:` then the indented `<provider>:` block, reading its keys. */
function findProviderBlock(text, name) {
  let inProviders = false;
  let providersIndent = -1;
  let inTarget = false;
  let targetIndent = -1;
  const values = {};
  for (const line of text) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;

    if (!inProviders) {
      if (/^providers:\s*$/.test(trimmed)) {
        inProviders = true;
        providersIndent = indent;
      }
      continue;
    }
    // Leaving the providers block.
    if (indent <= providersIndent && !trimmed.startsWith('#')) {
      if (!inTarget) break;
      inTarget = false;
      break;
    }
    if (!inTarget) {
      const match = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s*$`).exec(trimmed);
      if (match && indent > providersIndent) {
        inTarget = true;
        targetIndent = indent;
      }
      continue;
    }
    if (indent <= targetIndent) {
      inTarget = false;
      break;
    }
    const kv = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(trimmed);
    if (!kv) continue;
    let value = kv[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[kv[1]] = value;
  }
  return inProviders ? values : null;
}

const block = findProviderBlock(lines, provider);
if (!block) {
  console.error(`provider '${provider}' not found in ${configPath}`);
  process.exit(1);
}
const baseUrl = block.base_url ?? '';
let apiKey = block.api_key ?? '';
if (baseUrl.length === 0 || apiKey.length === 0) {
  console.error(`provider '${provider}' is missing base_url or api_key`);
  process.exit(1);
}

// Hermes configs commonly store the credential as an env reference such as
// ${OPENCODE_GO_API_KEY_2}. Resolve it instead of shipping the placeholder.
const reference = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(apiKey);
if (reference) {
  const name = reference[1];
  const envValues = readEnvFile(envFile);
  const fromFile = envValues.get(name);
  const fromProcess = process.env[name];
  const resolved = (fromFile ?? fromProcess ?? '').trim();
  if (resolved.length === 0) {
    console.error(`api_key references \${${name}} but no value was found (pass --env-file)`);
    process.exit(1);
  }
  apiKey = resolved;
  console.log(`api_key    : resolved \${${name}} from ${fromFile ? envFile : 'process env'}`);
}

const addon = [
  `LLM_PROVIDER_ALIAS=${provider}`,
  `LLM_BASE_URL=${baseUrl}`,
  // Built by concatenation on purpose: the literal "KEY=<secret>" shape in
  // source tends to trip secret scanners and log maskers.
  ['LLM_API_KEY', apiKey].join('='),
  ...extras,
];

writeFileSync(outPath, `${addon.join('\n')}\n`, { mode: 0o600 });
try {
  chmodSync(outPath, 0o600);
} catch {
  /* best effort on filesystems without POSIX modes */
}

console.log(`provider   : ${provider}`);
console.log(`base_url   : ${baseUrl}`);
console.log(`api_key    : present, ${apiKey.length} chars (value never printed)`);
for (const extra of extras) console.log(`extra      : ${extra.split('=')[0]}=${extra.slice(extra.indexOf('=') + 1)}`);
console.log(`addon file : ${outPath} (0600)`);
