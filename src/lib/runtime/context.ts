import { ARCHITECTURE_FILE } from '@/lib/files';
import type { ChatMessage, VersionSummary } from '@/lib/types';

/**
 * Context-window compression (supplementary plan §4.3).
 *
 * Under the budget the model sees every file verbatim — that is the common case
 * for these small projects and it keeps prompts honest. Over the budget we do not
 * truncate blindly: `index.html` and the files this run is actually about (the
 * file named in a runtime error, the element a visual edit targeted) stay
 * verbatim, everything else degrades to a signature summary that still tells the
 * model what lives where.
 *
 * The conversation is trimmed the same way: the last six messages verbatim,
 * anything older collapses into the version milestones it produced.
 *
 * The root `ARCHITECTURE.md` is outside all of that (S15-03): it is Alex's own
 * memory of the project, so it is injected **whole and first**, in `full` and in
 * `compressed` mode alike. A summarised memory file is worse than no memory file
 * (the headings survive, the actual constraint disappears) and a memory file
 * buried under 40KB of source is ignored by small models — hence the pin.
 */

export const VFS_FULL_TEXT_BUDGET = 40 * 1024;
export const RECENT_MESSAGE_WINDOW = 6;
const SYMBOL_LIMIT = 8;

export type ContextInput = {
  files: Record<string, string>;
  /** Paths that must stay verbatim even when the budget is blown. */
  focusPaths?: string[];
  messages?: ChatMessage[];
  versions?: VersionSummary[];
};

export type ContextStats = {
  totalBytes: number;
  budgetBytes: number;
  mode: 'full' | 'compressed';
  fullTextPaths: string[];
  summarisedPaths: string[];
  /** True when the root ARCHITECTURE.md exists and took the pinned top slot. */
  memoryPinned: boolean;
  messagesIncluded: number;
  messagesCompressed: number;
};

export type ContextBundle = {
  filesSection: string;
  conversationSection: string;
  stats: ContextStats;
};

function bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

function lineCount(text: string): number {
  if (text.length === 0) return 0;
  const newlines = text.split('\n').length;
  return text.endsWith('\n') ? newlines - 1 : newlines;
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

/** Best-effort "what is in this file" extraction, per extension. */
export function topSymbols(path: string, content: string, limit = SYMBOL_LIMIT): string[] {
  const extension = path.includes('.') ? path.slice(path.lastIndexOf('.') + 1).toLowerCase() : '';

  if (extension === 'html' || extension === 'svg') {
    const ids = [...content.matchAll(/\bid\s*=\s*["']([^"']+)["']/g)].map((m) => `#${m[1]}`);
    const classes = [...content.matchAll(/\bclass\s*=\s*["']([^"']+)["']/g)]
      .flatMap((m) => (m[1] ?? '').split(/\s+/))
      .map((name) => `.${name}`);
    const scripts = [...content.matchAll(/<script[^>]*src\s*=\s*["']([^"']+)["']/g)].map(
      (m) => `<script src=${m[1]}>`,
    );
    const styles = [...content.matchAll(/<link[^>]*href\s*=\s*["']([^"']+)["']/g)].map(
      (m) => `<link href=${m[1]}>`,
    );
    return unique([...ids, ...classes, ...scripts, ...styles]).slice(0, limit);
  }

  if (extension === 'css') {
    const selectors = [...content.matchAll(/(^|\})\s*([^{}@/][^{}]*?)\s*\{/g)].map((m) =>
      (m[2] ?? '').trim().replace(/\s+/g, ' '),
    );
    return unique(selectors).slice(0, limit);
  }

  if (extension === 'js') {
    const functions = [...content.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)/g)].map(
      (m) => `${m[1]}()`,
    );
    const classes = [...content.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1] ?? '');
    const assigned = [...content.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(|function)/g)].map(
      (m) => `${m[1]}()`,
    );
    const exports = [...content.matchAll(/\bexport\s+(?:default\s+)?(?:function|class|const)\s+([A-Za-z_$][\w$]*)/g)].map(
      (m) => `export ${m[1]}`,
    );
    return unique([...functions, ...classes, ...assigned, ...exports]).slice(0, limit);
  }

  if (extension === 'json') {
    const trimmed = content.trim();
    if (!trimmed.startsWith('{')) return [];
    const keys = [...trimmed.matchAll(/^\s*"([^"]+)"\s*:/gm)].map((m) => m[1] ?? '');
    return unique(keys).slice(0, limit);
  }

  if (extension === 'md') {
    const headings = [...content.matchAll(/^#{1,3}\s+(.+)$/gm)].map((m) => (m[1] ?? '').trim());
    return unique(headings).slice(0, limit);
  }

  return [];
}

/** `path (N lines, M bytes) — top symbols: a, b` */
export function summariseFile(path: string, content: string): string {
  const symbols = topSymbols(path, content);
  const header = `${path} (${lineCount(content)} lines, ${bytes(content)} bytes)`;
  return symbols.length > 0 ? `${header} — ${symbols.join(', ')}` : `${header} — (no symbols detected)`;
}

function formatFileBlock(path: string, content: string): string {
  return `--- ${path} ---\n${content}`;
}

function formatMessage(message: ChatMessage): string {
  const who =
    message.role === 'assistant'
      ? `assistant${message.agent ? ` (${message.agent})` : ''}`
      : message.role === 'system'
        ? 'system'
        : 'user';
  return `[${who}] ${message.content.trim()}`;
}

function formatVersionMilestones(versions: VersionSummary[]): string {
  if (versions.length === 0) return '';
  const items = versions.map((version) => `v${version.number} (${version.label})`);
  return `Previous versions: ${items.join(', ')}`;
}

/**
 * Builds the two prompt sections. `focusPaths` are kept verbatim even in
 * compressed mode; `index.html` always is, because it is the entry point the
 * model must never break. The root `ARCHITECTURE.md` is always verbatim *and*
 * first, in both modes (see the note at the top of this module).
 */
export function buildContext(input: ContextInput): ContextBundle {
  const entries = Object.entries(input.files);
  const totalBytes = entries.reduce((sum, [path, content]) => sum + bytes(path) + bytes(content), 0);
  const focus = new Set(input.focusPaths ?? []);

  // Pulled out of the budget loop on purpose: the memory file has its own 8KB
  // hard cap (lib/files.ts), so it can never be the reason a prompt explodes,
  // and it must never be the thing that degrades to a one-line summary.
  const memoryContent = input.files[ARCHITECTURE_FILE];
  const hasMemory = typeof memoryContent === 'string';
  const projectEntries = hasMemory ? entries.filter(([path]) => path !== ARCHITECTURE_FILE) : entries;

  const fullTextPaths: string[] = [];
  const summarisedPaths: string[] = [];
  if (hasMemory) fullTextPaths.push(ARCHITECTURE_FILE);

  let filesSection: string;
  const mode: 'full' | 'compressed' = totalBytes <= VFS_FULL_TEXT_BUDGET ? 'full' : 'compressed';

  if (mode === 'full') {
    for (const [path] of projectEntries) fullTextPaths.push(path);
    const blocks = hasMemory ? [formatFileBlock(ARCHITECTURE_FILE, memoryContent)] : [];
    blocks.push(...projectEntries.map(([path, content]) => formatFileBlock(path, content)));
    filesSection = blocks.join('\n\n');
  } else {
    const blocks: string[] = [];
    if (hasMemory) blocks.push(formatFileBlock(ARCHITECTURE_FILE, memoryContent));
    for (const [path, content] of projectEntries) {
      const keepFull = path === 'index.html' || focus.has(path);
      if (keepFull) {
        fullTextPaths.push(path);
        blocks.push(formatFileBlock(path, content));
      } else {
        summarisedPaths.push(path);
      }
    }
    const summaries = summarisedPaths.map((path) => summariseFile(path, input.files[path] ?? ''));
    if (summaries.length > 0) {
      blocks.push(
        ['--- other files (summarised to stay inside the context budget) ---', ...summaries].join('\n'),
      );
    }
    filesSection = blocks.join('\n\n');
  }

  const messages = input.messages ?? [];
  const recent = messages.slice(-RECENT_MESSAGE_WINDOW);
  const older = messages.slice(0, Math.max(0, messages.length - RECENT_MESSAGE_WINDOW));
  const conversationLines: string[] = [];

  const milestones = formatVersionMilestones(input.versions ?? []);
  if (older.length > 0) {
    conversationLines.push(milestones.length > 0 ? milestones : `Earlier conversation: ${older.length} messages omitted.`);
  } else if (milestones.length > 0 && messages.length === 0) {
    conversationLines.push(milestones);
  }
  conversationLines.push(...recent.map(formatMessage));

  return {
    filesSection,
    conversationSection: conversationLines.join('\n'),
    stats: {
      totalBytes,
      budgetBytes: VFS_FULL_TEXT_BUDGET,
      mode,
      fullTextPaths,
      summarisedPaths,
      memoryPinned: hasMemory,
      messagesIncluded: recent.length,
      messagesCompressed: older.length,
    },
  };
}
