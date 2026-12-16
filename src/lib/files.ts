import { z } from 'zod';

/**
 * Project file-set validation (blueprint v4.1 §4.1.3 tail).
 *
 * The same rules gate the manual-save endpoint (POST /api/projects/:id/files)
 * and the seed fixtures, so a seed project can never contain something a user
 * would be forbidden to save.
 */

export const ALLOWED_EXTENSIONS = ['html', 'css', 'js', 'json', 'svg', 'md'] as const;
/** Project files the model may create or change. */
export const MAX_FILES = 8;
/**
 * The root `ARCHITECTURE.md` is the only file allowed outside the eight project
 * files: it gets one slot of its own, so a legal snapshot has at most 9 entries.
 */
export const MAX_TOTAL_FILES = MAX_FILES + 1;
export const MAX_FILE_BYTES = 80 * 1024;
export const MAX_TOTAL_BYTES = 250 * 1024;
export const ENTRY_FILE = 'index.html';
/** Root-level memory file: notes the model keeps for its own later turns. */
export const ARCHITECTURE_FILE = 'ARCHITECTURE.md';
/** The memory file is re-read on every turn, so it has a much smaller budget. */
export const MAX_ARCHITECTURE_BYTES = 8 * 1024;

/**
 * One path segment: no leading dot (kills `..`), no separators, no spaces.
 * The leading-dot rule also keeps the reserved `.atoms/` directory out of this
 * release: a `.atoms/notes.md` path can never pass normalisation.
 */
const SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

export type FileValidation =
  | { ok: true; files: Record<string, string> }
  | { ok: false; message: string };

/**
 * Returns the canonical path (`./a.css` -> `a.css`) or null when the path is
 * not allowed: absolute paths, `..`, backslashes, empty segments and unknown
 * extensions are all rejected.
 */
export function normalizeFilePath(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  let path = raw.trim();
  while (path.startsWith('./')) path = path.slice(2);
  if (path.length === 0 || path.length > 200) return null;
  if (path.includes('\\') || path.includes('\u0000')) return null;
  if (path.startsWith('/')) return null;

  const segments = path.split('/');
  for (const segment of segments) {
    if (segment.length === 0) return null;
    if (segment === '.' || segment === '..') return null;
    if (!SEGMENT_RE.test(segment)) return null;
  }

  const last = segments[segments.length - 1] as string;
  const dot = last.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = last.slice(dot + 1).toLowerCase();
  if (!(ALLOWED_EXTENSIONS as readonly string[]).includes(ext)) return null;

  return path;
}

const FileMapSchema = z.record(z.string(), z.string());

/** Validates a whole snapshot: paths, count, per-file and total byte budget. */
export function validateProjectFiles(input: unknown): FileValidation {
  const parsed = FileMapSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: 'files must be an object mapping path -> contents' };
  }

  const entries = Object.entries(parsed.data);
  if (entries.length === 0) return { ok: false, message: 'at least one file is required' };
  if (entries.length > MAX_TOTAL_FILES) {
    return {
      ok: false,
      message:
        `at most ${MAX_FILES} project files plus ${ARCHITECTURE_FILE} are allowed ` +
        `(${MAX_TOTAL_FILES} entries in total, got ${entries.length})`,
    };
  }

  const files: Record<string, string> = {};
  let totalBytes = 0;
  let projectFileCount = 0;
  for (const [rawPath, contents] of entries) {
    const path = normalizeFilePath(rawPath);
    if (!path) return { ok: false, message: `invalid file path: ${rawPath}` };
    if (Object.prototype.hasOwnProperty.call(files, path)) {
      return { ok: false, message: `duplicate file path after normalisation: ${path}` };
    }
    // Only the root ARCHITECTURE.md is special; a nested `*/ARCHITECTURE.md` counts
    // as an ordinary project file like any other .md.
    const isMemoryFile = path === ARCHITECTURE_FILE;
    if (!isMemoryFile) {
      projectFileCount += 1;
      if (projectFileCount > MAX_FILES) {
        return {
          ok: false,
          message:
            `at most ${MAX_FILES} project files are allowed (got ${projectFileCount}); ` +
            `${ARCHITECTURE_FILE} has its own extra slot`,
        };
      }
    }
    const bytes = Buffer.byteLength(contents, 'utf8');
    const fileBudget = isMemoryFile ? MAX_ARCHITECTURE_BYTES : MAX_FILE_BYTES;
    if (bytes > fileBudget) {
      return { ok: false, message: `${path} exceeds ${fileBudget} bytes (${bytes})` };
    }
    totalBytes += bytes;
    if (totalBytes > MAX_TOTAL_BYTES) {
      return { ok: false, message: `snapshot exceeds ${MAX_TOTAL_BYTES} bytes` };
    }
    files[path] = contents;
  }

  const entry = files[ENTRY_FILE];
  if (typeof entry !== 'string' || entry.trim().length === 0) {
    return { ok: false, message: `${ENTRY_FILE} is required and must not be empty` };
  }

  return { ok: true, files };
}
