import { z } from 'zod';

/**
 * Project file-set validation (blueprint v4.1 §4.1.3 tail).
 *
 * The same rules gate the manual-save endpoint (POST /api/projects/:id/files)
 * and the seed fixtures, so a seed project can never contain something a user
 * would be forbidden to save.
 */

export const ALLOWED_EXTENSIONS = ['html', 'css', 'js', 'json', 'svg', 'md'] as const;
export const MAX_FILES = 8;
export const MAX_FILE_BYTES = 80 * 1024;
export const MAX_TOTAL_BYTES = 250 * 1024;
export const ENTRY_FILE = 'index.html';

/** One path segment: no leading dot (kills `..`), no separators, no spaces. */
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
  if (entries.length > MAX_FILES) {
    return { ok: false, message: `at most ${MAX_FILES} files are allowed (got ${entries.length})` };
  }

  const files: Record<string, string> = {};
  let totalBytes = 0;
  for (const [rawPath, contents] of entries) {
    const path = normalizeFilePath(rawPath);
    if (!path) return { ok: false, message: `invalid file path: ${rawPath}` };
    if (Object.prototype.hasOwnProperty.call(files, path)) {
      return { ok: false, message: `duplicate file path after normalisation: ${path}` };
    }
    const bytes = Buffer.byteLength(contents, 'utf8');
    if (bytes > MAX_FILE_BYTES) {
      return { ok: false, message: `${path} exceeds ${MAX_FILE_BYTES} bytes (${bytes})` };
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
