import { buildBridgeScript, type BridgeStorageSeed } from './bridge';

/**
 * Sandboxed srcDoc assembly (blueprint v4.1 §4.3).
 *
 * - CSP is injected as the FIRST child of `<head>`, so no generated markup can
 *   load an external script, font, image, form target or network resource;
 * - `./styles.css`, `/styles.css` and `styles.css` (and the same forms for JS)
 *   are inlined from the project snapshot; missing references are auto-injected;
 * - inlined JS escapes `</script`, the seed JSON escapes `<` as `\u003c`;
 * - `*.md` memory files (root `ARCHITECTURE.md`) are never inlined and never
 *   warned about: they are notes for the model, not preview assets;
 * - the Runtime Bridge is injected before every business script.
 *
 * `sandbox` deliberately omits `allow-same-origin`: the frame gets an opaque
 * origin, which is why the bridge (not the real Storage APIs) serves the app.
 */

export const PREVIEW_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none';";

export const PREVIEW_SANDBOX = 'allow-scripts allow-forms allow-modals';

export type BuildSrcDocInput = {
  projectId: string;
  files: Record<string, string>;
  bridgeToken: string;
  storageSeed?: BridgeStorageSeed;
};

export type BuildSrcDocResult = {
  srcDoc: string;
  csp: string;
  sandbox: string;
  bridgeToken: string;
  /** Every project file whose contents were inlined into the document. */
  inlined: string[];
  /** Non-fatal notes for the Console panel (dropped external refs, fallbacks). */
  warnings: string[];
};

function escapeInlineScript(js: string): string {
  return js.replace(/<\/(script)/gi, '<\\/$1');
}

function escapeComment(value: string): string {
  return value.replace(/--/g, '- -').replace(/>/g, '&gt;');
}

function readAttribute(tag: string, name: string): string | null {
  const pattern = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = pattern.exec(tag);
  if (!match) return null;
  return (match[2] ?? match[3] ?? match[4] ?? '').trim();
}

/** Maps a srcDoc reference (`./a.css`, `/a.css`, `a.css?v=1`) onto a project path. */
function resolveProjectPath(reference: string, files: Record<string, string>): string | null {
  let path = reference.trim();
  const cut = path.search(/[?#]/);
  if (cut >= 0) path = path.slice(0, cut);
  while (path.startsWith('./')) path = path.slice(2);
  if (path.startsWith('/')) path = path.slice(1);
  if (path.length === 0) return null;
  return Object.prototype.hasOwnProperty.call(files, path) ? path : null;
}

/**
 * Memory files (`*.md`) are notes the model writes for itself, never preview
 * assets: the preview ignores them silently instead of reporting a broken
 * stylesheet/script reference for a file that was never meant to be loaded.
 */
function isMemoryFile(path: string): boolean {
  return /\.md$/i.test(path);
}

function insertIntoHead(html: string, block: string): string {
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) {
    const at = head.index + head[0].length;
    return `${html.slice(0, at)}\n${block}\n${html.slice(at)}`;
  }
  const htmlTag = /<html\b[^>]*>/i.exec(html);
  if (htmlTag) {
    const at = htmlTag.index + htmlTag[0].length;
    return `${html.slice(0, at)}\n<head>\n${block}\n</head>\n${html.slice(at)}`;
  }
  return `<head>\n${block}\n</head>\n${html}`;
}

function insertBeforeHeadClose(html: string, block: string): string {
  const close = /<\/head\s*>/i.exec(html);
  if (close) return `${html.slice(0, close.index)}${block}\n${html.slice(close.index)}`;
  const body = /<body\b[^>]*>/i.exec(html);
  if (body) return `${html.slice(0, body.index)}${block}\n${html.slice(body.index)}`;
  return `${html}\n${block}`;
}

function insertBeforeBodyClose(html: string, block: string): string {
  const close = /<\/body\s*>/i.exec(html);
  if (close) return `${html.slice(0, close.index)}${block}\n${html.slice(close.index)}`;
  return `${html}\n${block}`;
}

function emptyEntryDoc(warnings: string[]): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head><meta charset="utf-8" /><title>No entry file</title></head>',
    '<body style="font-family: ui-sans-serif, system-ui; padding: 48px; color: #1f2421">',
    '<h1 style="font-family: Georgia, serif">index.html is missing</h1>',
    '<p style="color: #6b7280">The project snapshot has no non-empty index.html, so there is nothing to preview.</p>',
    '</body>',
    '</html>',
    ...warnings.map((warning) => `<!-- ${escapeComment(warning)} -->`),
  ].join('\n');
}

export function buildSrcDoc(input: BuildSrcDocInput): BuildSrcDocResult {
  const storageSeed: BridgeStorageSeed = input.storageSeed ?? { local: {}, session: {} };
  const entry = input.files['index.html'] ?? '';
  const inlined: string[] = [];
  const warnings: string[] = [];

  if (entry.trim().length === 0) {
    return {
      srcDoc: emptyEntryDoc(warnings),
      csp: PREVIEW_CSP,
      sandbox: PREVIEW_SANDBOX,
      bridgeToken: input.bridgeToken,
      inlined,
      warnings,
    };
  }

  let html = entry;

  // 1. Any author-supplied CSP meta would compete with ours: drop it first.
  html = html.replace(
    /<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi,
    '',
  );

  // 2. Inline project stylesheets / scripts; drop everything external (CSP would
  //    block it anyway, so leaving it in would only look like a silent failure).
  const referencedCss = new Set<string>();
  const referencedJs = new Set<string>();

  html = html.replace(/<link\b[^>]*>/gi, (tag: string) => {
    const href = readAttribute(tag, 'href');
    const rel = (readAttribute(tag, 'rel') ?? '').toLowerCase();
    if (!href) return tag;
    const path = resolveProjectPath(href, input.files);
    if (path !== null && isMemoryFile(path)) {
      return `<!-- atoms: memory file, not a stylesheet: ${escapeComment(href)} -->`;
    }
    if (!rel.includes('stylesheet')) {
      warnings.push(`dropped non-stylesheet <link>: ${href}`);
      return `<!-- atoms: removed link ${escapeComment(href)} -->`;
    }
    if (!path) {
      warnings.push(`dropped external stylesheet (CSP blocks it): ${href}`);
      return `<!-- atoms: external stylesheet removed ${escapeComment(href)} -->`;
    }
    referencedCss.add(path);
    inlined.push(path);
    return `<style data-atoms-file="${path}">\n${input.files[path] ?? ''}\n</style>`;
  });

  html = html.replace(
    /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi,
    (tag: string, attributes: string) => {
      const src = readAttribute(attributes, 'src');
      if (src === null) return tag; // authored inline script: keep as-is
      const path = resolveProjectPath(src, input.files);
      if (path !== null && isMemoryFile(path)) {
        return `<!-- atoms: memory file, not a script: ${escapeComment(src)} -->`;
      }
      if (!path) {
        warnings.push(`dropped external script (CSP blocks it): ${src}`);
        return `<!-- atoms: external script removed ${escapeComment(src)} -->`;
      }
      referencedJs.add(path);
      inlined.push(path);
      return `<script data-atoms-file="${path}">\n${escapeInlineScript(
        input.files[path] ?? '',
      )}\n</script>`;
    },
  );

  // 3. Bridge + CSP first inside <head>.
  const bridge = buildBridgeScript({
    token: input.bridgeToken,
    projectId: input.projectId,
    storageSeed,
  });
  const prelude = [
    `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`,
    `<script data-atoms-bridge="1">${escapeInlineScript(bridge)}</script>`,
  ].join('\n');
  html = insertIntoHead(html, prelude);

  // 4. Fallback injection when index.html forgot to reference its own assets.
  const headFallback: string[] = [];
  if (!referencedCss.has('styles.css') && typeof input.files['styles.css'] === 'string') {
    headFallback.push(
      `<style data-atoms-file="styles.css" data-atoms-fallback="1">\n${input.files['styles.css']}\n</style>`,
    );
    inlined.push('styles.css');
    warnings.push('styles.css was not referenced by index.html; injected as a fallback style block');
  }
  if (headFallback.length > 0) html = insertBeforeHeadClose(html, headFallback.join('\n'));

  if (!referencedJs.has('app.js') && typeof input.files['app.js'] === 'string') {
    html = insertBeforeBodyClose(
      html,
      `<script data-atoms-file="app.js" data-atoms-fallback="1">\n${escapeInlineScript(
        input.files['app.js'],
      )}\n</script>`,
    );
    inlined.push('app.js');
    warnings.push('app.js was not referenced by index.html; injected before </body>');
  }

  return {
    srcDoc: html,
    csp: PREVIEW_CSP,
    sandbox: PREVIEW_SANDBOX,
    bridgeToken: input.bridgeToken,
    inlined,
    warnings,
  };
}
