import { normalizeFilePath, validateProjectFiles } from '@/lib/files';

/**
 * Character-level streaming tag parser (supplementary plan §4.2).
 *
 * Wire format produced by the model:
 *   <atoms_plan>one-line approach</atoms_plan>
 *   <atoms_file path="index.html">…</atoms_file>
 *   <atoms_summary>delivery summary</atoms_summary>
 *   <atoms_suggestions>["…","…","…"]</atoms_suggestions>
 *
 * Design constraints that are easy to get wrong and are therefore explicit here:
 *  1. chunks arrive at arbitrary boundaries, so a closing tag such as
 *     `</atoms_` + `file>` can straddle two chunks. Every scan keeps a tail
 *     hold-back window (`partialSuffixLength`) so a partial tag is never
 *     consumed as content;
 *  2. `path="x"`, `path='x'` and `path=x` are all accepted and the value is
 *     canonicalised through `normalizeFilePath`; a rejected path is an error,
 *     not a silent drop, and its block never produces `file.end`;
 *  3. a model that wraps the file body in a Markdown fence gets the fence
 *     stripped instead of written into the file. The decision needs the whole
 *     fence line, so the first characters are held back until it is known;
 *  4. `file.end` is emitted only when the block closed AND the path is valid —
 *     the control plane treats `file.end` as "this write really happened".
 */

const TAG_PREFIX = '<atoms_';
const OPEN_PLAN = '<atoms_plan>';
const OPEN_FILE = '<atoms_file';
const OPEN_SUMMARY = '<atoms_summary>';
const OPEN_SUGGESTIONS = '<atoms_suggestions>';

/** Longest suffix held back while scanning for a closing tag (`\n```\n` + slack). */
const TAIL_HOLD = 8;

type BlockName = 'plan' | 'file' | 'summary' | 'suggestions';
type ParserState = 'text' | BlockName;

export type ParserEvent =
  | { type: 'plan'; text: string }
  | { type: 'file.start'; path: string }
  | { type: 'file.delta'; path: string; chunk: string }
  | { type: 'file.end'; path: string; bytes: number };

export type ParseResult = {
  plan: string | null;
  files: Record<string, string>;
  summary: string;
  suggestions: string[];
  /** Problems that must trigger the single automatic retry. */
  errors: string[];
  /** Non-fatal notes (e.g. unusable suggestion array). */
  warnings: string[];
};

export type ParserOptions = {
  onEvent?: (event: ParserEvent) => void;
};

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Length of the longest suffix of `buffer` that is a *proper* prefix of `tag`. */
function partialSuffixLength(buffer: string, tag: string): number {
  const max = Math.min(buffer.length, tag.length - 1);
  for (let length = max; length > 0; length -= 1) {
    if (buffer.slice(buffer.length - length) === tag.slice(0, length)) return length;
  }
  return 0;
}

/** Same idea for an opening tag: how much of a trailing fragment must we keep. */
function partialPrefixLength(buffer: string): number {
  return partialSuffixLength(buffer, TAG_PREFIX);
}

/** `path="x" | path='x' | path=x` — returns the raw attribute value or null. */
function readPathAttribute(attributes: string): string | null {
  const quoted = /(?:^|\s)path\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attributes);
  if (quoted) return quoted[1] ?? quoted[2] ?? '';
  const bare = /(?:^|\s)path\s*=\s*([^\s"'>]+)/.exec(attributes);
  return bare ? (bare[1] as string) : null;
}

type OpenTagMatch =
  | { name: BlockName; length: number; rawPath: string | null }
  | 'incomplete'
  | null;

function matchOpenTag(buffer: string): OpenTagMatch {
  if (buffer.startsWith(OPEN_PLAN)) return { name: 'plan', length: OPEN_PLAN.length, rawPath: null };
  if (buffer.startsWith(OPEN_SUMMARY)) {
    return { name: 'summary', length: OPEN_SUMMARY.length, rawPath: null };
  }
  if (buffer.startsWith(OPEN_SUGGESTIONS)) {
    return { name: 'suggestions', length: OPEN_SUGGESTIONS.length, rawPath: null };
  }
  if (buffer.startsWith(OPEN_FILE)) {
    const gt = buffer.indexOf('>');
    if (gt < 0) return buffer.length > 600 ? null : 'incomplete';
    const attributes = buffer.slice(OPEN_FILE.length, gt);
    return { name: 'file', length: gt + 1, rawPath: readPathAttribute(attributes) };
  }
  // A strict prefix of one of the known tags: wait for the rest of the chunk.
  for (const tag of [OPEN_PLAN, OPEN_FILE, OPEN_SUMMARY, OPEN_SUGGESTIONS]) {
    if (tag.startsWith(buffer)) return 'incomplete';
  }
  return null;
}

function closingTagFor(state: BlockName): string {
  return `</atoms_${state}>`;
}

/** Removes a trailing Markdown fence (and the newline before it). */
export function stripTrailingFence(text: string): string {
  const match = /\n?[ \t]*```[ \t]*\r?\n?$/.exec(text);
  return match ? text.slice(0, match.index) : text;
}

/** Removes a leading Markdown fence line (```html\n). */
export function stripLeadingFence(text: string): string {
  return text.replace(/^[ \t]*```[a-zA-Z0-9_+-]*[ \t]*\r?\n/, '');
}

/** Full fence strip for a completed body. */
export function stripCodeFences(text: string): string {
  return stripTrailingFence(stripLeadingFence(text));
}

/** Lenient JSON-array reader for `<atoms_suggestions>`. */
function parseSuggestions(text: string): string[] {
  const trimmed = stripCodeFences(text).trim();
  if (trimmed.length === 0) return [];
  const start = trimmed.indexOf('[');
  const end = trimmed.lastIndexOf(']');
  const candidate = start >= 0 && end > start ? trimmed.slice(start, end + 1) : trimmed;
  try {
    const parsed: unknown = JSON.parse(candidate);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
        .slice(0, 3);
    }
  } catch {
    /* fall through to the line splitter */
  }
  return trimmed
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*\d.\s]+/, '').replace(/^"|",?$|"$/g, '').trim())
    .filter((line) => line.length > 0)
    .slice(0, 3);
}

export class AtomsStreamParser {
  private buffer = '';
  private state: ParserState = 'text';
  private readonly onEvent?: (event: ParserEvent) => void;

  private plan = '';
  private summary = '';
  private suggestionsRaw = '';
  private readonly files: Record<string, string> = {};
  private readonly errors: string[] = [];
  private readonly warnings: string[] = [];

  /* current file block */
  private rawPath: string | null = null;
  private filePath: string | null = null;
  private fileRaw = '';
  private fileEmitted = 0;
  private startOffset = 0;
  private startDecided = false;
  private skipFile = false;

  constructor(options: ParserOptions = {}) {
    this.onEvent = options.onEvent;
  }

  push(chunk: string): void {
    if (chunk.length === 0) return;
    this.buffer += chunk;
    this.drain();
  }

  finish(): ParseResult {
    if (this.state !== 'text') {
      const where = this.state === 'file' ? (this.filePath ?? this.rawPath ?? '').trim() : '';
      this.errors.push(`unclosed <atoms_${this.state}>${where ? ` for ${where}` : ''}`);
      // A file whose block never closed is NOT reported as written (red line 2).
      this.resetFileBlock();
      this.state = 'text';
    }

    if (Object.keys(this.files).length === 0 && this.errors.length === 0) {
      this.errors.push('no <atoms_file> block was produced');
    }

    return {
      plan: this.plan.length > 0 ? this.plan.trim() : null,
      files: { ...this.files },
      summary: this.summary.trim(),
      suggestions: parseSuggestions(this.suggestionsRaw),
      errors: [...this.errors],
      warnings: [...this.warnings],
    };
  }

  private drain(): void {
    for (;;) {
      if (this.state === 'text') {
        const index = this.buffer.indexOf(TAG_PREFIX);
        if (index < 0) {
          const keep = partialPrefixLength(this.buffer);
          this.buffer = keep > 0 ? this.buffer.slice(this.buffer.length - keep) : '';
          return;
        }
        if (index > 0) this.buffer = this.buffer.slice(index);

        const open = matchOpenTag(this.buffer);
        if (open === 'incomplete') return;
        if (open === null) {
          // `<atoms_` followed by something we do not recognise: drop one char.
          this.buffer = this.buffer.slice(1);
          continue;
        }
        this.buffer = this.buffer.slice(open.length);
        this.beginBlock(open.name, open.rawPath);
        continue;
      }

      const closeTag = closingTagFor(this.state);
      const index = this.buffer.indexOf(closeTag);
      if (index < 0) {
        const keep = partialSuffixLength(this.buffer, closeTag);
        const safeEnd = this.buffer.length - keep;
        if (safeEnd > 0) {
          this.appendContent(this.buffer.slice(0, safeEnd));
          this.buffer = this.buffer.slice(safeEnd);
        }
        return;
      }
      if (index > 0) this.appendContent(this.buffer.slice(0, index));
      this.buffer = this.buffer.slice(index + closeTag.length);
      this.endBlock();
    }
  }

  private beginBlock(name: BlockName, rawPath: string | null): void {
    this.state = name;
    if (name === 'plan') this.plan = '';
    if (name === 'summary') this.summary = '';
    if (name === 'suggestions') this.suggestionsRaw = '';
    if (name === 'file') {
      this.resetFileBlock();
      this.rawPath = rawPath;
      const normalized = rawPath === null ? null : normalizeFilePath(rawPath);
      if (rawPath === null) {
        this.errors.push('<atoms_file> is missing the path attribute');
        this.skipFile = true;
      } else if (normalized === null) {
        this.errors.push(`invalid file path: ${rawPath}`);
        this.skipFile = true;
      } else {
        this.filePath = normalized;
        this.onEvent?.({ type: 'file.start', path: normalized });
      }
    }
  }

  private appendContent(chunk: string): void {
    switch (this.state) {
      case 'plan':
        this.plan += chunk;
        return;
      case 'summary':
        this.summary += chunk;
        return;
      case 'suggestions':
        this.suggestionsRaw += chunk;
        return;
      case 'file':
        this.appendFileContent(chunk);
        return;
      default:
        return;
    }
  }

  private appendFileContent(chunk: string): void {
    if (this.skipFile || this.filePath === null) return;
    this.fileRaw += chunk;

    const offset = this.resolveStartOffset();
    if (offset === null) return;

    const region = this.fileRaw.slice(offset);
    const safeEnd = region.length - TAIL_HOLD;
    if (safeEnd > this.fileEmitted) {
      const delta = region.slice(this.fileEmitted, safeEnd);
      this.fileEmitted = safeEnd;
      if (delta.length > 0) this.onEvent?.({ type: 'file.delta', path: this.filePath, chunk: delta });
    }
  }

  /** Decides where the real body starts (fence line vs. raw content). */
  private resolveStartOffset(): number | null {
    if (this.startDecided) return this.startOffset;

    // Model output normally opens with a newline after the tag; a fence line may
    // follow. Both are layout, not content, so skip to the first real character.
    const firstNonSpace = this.fileRaw.search(/[^ \t\r\n]/);
    if (firstNonSpace < 0) return null; // nothing but whitespace so far

    const tail = this.fileRaw.slice(firstNonSpace);
    if (tail.startsWith('```')) {
      const newline = this.fileRaw.indexOf('\n', firstNonSpace);
      if (newline < 0) return null; // fence line not complete yet
      this.startOffset = newline + 1;
      this.startDecided = true;
      return this.startOffset;
    }
    // A single backtick could still become a fence: keep waiting for more input.
    if ('```'.startsWith(tail.slice(0, 3))) return null;

    this.startOffset = firstNonSpace;
    this.startDecided = true;
    return this.startOffset;
  }

  private endBlock(): void {
    const state = this.state;
    this.state = 'text';

    if (state === 'file') {
      const path = this.filePath;
      const skip = this.skipFile;
      const offset = this.startDecided ? this.startOffset : 0;
      const raw = this.fileRaw;
      const alreadyEmitted = this.fileEmitted;
      this.resetFileBlock();
      if (skip || path === null) return;

      const content = stripTrailingFence(raw.slice(offset));
      if (content.length > alreadyEmitted) {
        const delta = content.slice(alreadyEmitted);
        if (delta.length > 0) this.onEvent?.({ type: 'file.delta', path, chunk: delta });
      }
      this.files[path] = content;
      this.onEvent?.({ type: 'file.end', path, bytes: byteLength(content) });
      return;
    }

    if (state === 'plan') {
      const text = this.plan.trim();
      if (text.length === 0) this.warnings.push('<atoms_plan> was empty');
      else this.onEvent?.({ type: 'plan', text });
      return;
    }

    if (state === 'summary') {
      if (this.summary.trim().length === 0) this.warnings.push('<atoms_summary> was empty');
      return;
    }

    if (state === 'suggestions') {
      const items = parseSuggestions(this.suggestionsRaw);
      if (items.length === 0) this.warnings.push('<atoms_suggestions> was not a usable JSON array');
    }
  }

  private resetFileBlock(): void {
    this.rawPath = null;
    this.filePath = null;
    this.fileRaw = '';
    this.fileEmitted = 0;
    this.startOffset = 0;
    this.startDecided = false;
    this.skipFile = false;
  }
}

/** Convenience wrapper: parse a complete assistant message in one go. */
export function parseAssistantOutput(text: string, options: ParserOptions = {}): ParseResult {
  const parser = new AtomsStreamParser(options);
  parser.push(text);
  return parser.finish();
}

/* -------------------------------------------------------------------------- */
/* Merge + validate (§4.2 tail)                                               */
/* -------------------------------------------------------------------------- */

export type MergeOutcome =
  | { ok: true; files: Record<string, string> }
  | { ok: false; message: string; merged: Record<string, string> };

/**
 * Overlay semantics: `changedFiles` wins, unmentioned files survive untouched,
 * `deletedFiles` are removed. The result is then checked with the very same
 * `validateProjectFiles` that gates manual saves and the seed fixtures.
 */
export function mergeChangedFiles(
  currentFiles: Record<string, string>,
  changedFiles: Record<string, string>,
  deletedFiles: string[] = [],
): Record<string, string> {
  const merged: Record<string, string> = { ...currentFiles, ...changedFiles };
  for (const path of deletedFiles) delete merged[path];
  return merged;
}

export function mergeAndValidate(
  currentFiles: Record<string, string>,
  changedFiles: Record<string, string>,
  deletedFiles: string[] = [],
): MergeOutcome {
  const changedCount = Object.keys(changedFiles).length;
  const merged = mergeChangedFiles(currentFiles, changedFiles, deletedFiles);
  if (changedCount === 0 && deletedFiles.length === 0) {
    return { ok: false, message: 'the model produced no file changes', merged };
  }
  const validation = validateProjectFiles(merged);
  if (!validation.ok) return { ok: false, message: validation.message, merged };
  return { ok: true, files: validation.files };
}
