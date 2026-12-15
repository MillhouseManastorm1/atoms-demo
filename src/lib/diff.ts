import { structuredPatch } from 'diff';
import type { DiffFile, DiffFileStatus, VersionDiff } from './types';

/**
 * Deterministic, server-computed version diff (blueprint v4.1 §1.2 / §3.2).
 *
 * It is always derived from the two immutable `files_json` snapshots stored in
 * PostgreSQL — never from anything the client claims — so `GET /api/projects/:id`
 * can be checked against the snapshots by hand.
 */

const CONTEXT_LINES = 3;

function hunkToPatch(hunks: ReturnType<typeof structuredPatch>['hunks']): string {
  return hunks
    .map((hunk) => {
      const header = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
      return [header, ...hunk.lines].join('\n');
    })
    .join('\n');
}

function countChanges(hunks: ReturnType<typeof structuredPatch>['hunks']): {
  additions: number;
  deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) additions += 1;
      else if (line.startsWith('-')) deletions += 1;
    }
  }
  return { additions, deletions };
}

function buildFileDiff(path: string, before: string, after: string): DiffFile | null {
  const hunks = structuredPatch(path, path, before, after, '', '', {
    context: CONTEXT_LINES,
    stripTrailingCr: true,
  }).hunks;
  if (hunks.length === 0) return null;
  const { additions, deletions } = countChanges(hunks);
  const status: DiffFileStatus = before.length === 0 ? 'added' : after.length === 0 ? 'removed' : 'modified';
  return { path, status, patch: hunkToPatch(hunks), additions, deletions };
}

/** Compares two file snapshots, returning only files whose contents changed. */
export function diffSnapshots(
  previous: Record<string, string>,
  next: Record<string, string>,
): DiffFile[] {
  const paths = Array.from(new Set([...Object.keys(previous), ...Object.keys(next)])).sort();
  const files: DiffFile[] = [];
  for (const path of paths) {
    const before = previous[path] ?? '';
    const after = next[path] ?? '';
    if (before === after) continue;
    const fileDiff = buildFileDiff(path, before, after);
    if (fileDiff) files.push(fileDiff);
  }
  return files;
}

export function computeVersionDiff(
  from: { id: string; number: number } | null,
  previousFiles: Record<string, string> | null,
  to: { id: string; number: number },
  nextFiles: Record<string, string>,
): VersionDiff {
  const files = previousFiles ? diffSnapshots(previousFiles, nextFiles) : [];
  return {
    from,
    to,
    files,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
  };
}
