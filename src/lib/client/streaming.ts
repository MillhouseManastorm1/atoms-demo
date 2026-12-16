import type { RunEvent } from '@/lib/types';

/**
 * Client-side reconstruction of the files a run is writing RIGHT NOW, from the
 * `file.start` / `file.delta` / `file.end` events the server already streams.
 *
 * This is display-only state: it never feeds a save, never invents content, and
 * its only job is to let the Code panel show real deltas while the run is still
 * open. `version.created` resets it, because from that point the committed
 * `detail.files` are the truth and the stream is stale by definition.
 *
 * Kept as a pure reducer so the batching logic in `WorkspaceApp` (80 ms windows)
 * cannot drift from what the tests assert.
 */

export type StreamingFiles = {
  /** Paths in the order they started streaming. */
  order: string[];
  /** Path -> content received so far. */
  contents: Record<string, string>;
  /** The file currently receiving deltas. */
  activePath: string | null;
  /** Paths whose `file.end` arrived (complete, but not yet committed). */
  done: string[];
};

export const EMPTY_STREAMING: StreamingFiles = {
  order: [],
  contents: {},
  activePath: null,
  done: [],
};

/** True for the three event types that carry file content. */
export function isStreamingEvent(event: RunEvent): boolean {
  return event.type === 'file.start' || event.type === 'file.delta' || event.type === 'file.end';
}

export function reduceStreaming(
  state: StreamingFiles,
  events: readonly RunEvent[],
): StreamingFiles {
  let next = state;

  for (const event of events) {
    if (event.type === 'version.created') {
      // Committed: `detail.files` is authoritative from here on.
      next = EMPTY_STREAMING;
      continue;
    }

    const path = typeof event.path === 'string' ? event.path : '';
    if (path.length === 0) continue;

    const known = Object.prototype.hasOwnProperty.call(next.contents, path);

    if (event.type === 'file.start') {
      next = {
        ...next,
        order: known ? next.order : [...next.order, path],
        contents: known ? next.contents : { ...next.contents, [path]: '' },
        activePath: path,
      };
      continue;
    }

    if (event.type === 'file.delta') {
      const chunk = typeof event.chunk === 'string' ? event.chunk : '';
      next = {
        ...next,
        order: next.order.includes(path) ? next.order : [...next.order, path],
        contents: { ...next.contents, [path]: (next.contents[path] ?? '') + chunk },
        activePath: path,
      };
      continue;
    }

    if (event.type === 'file.end') {
      next = {
        ...next,
        order: next.order.includes(path) ? next.order : [...next.order, path],
        done: next.done.includes(path) ? next.done : [...next.done, path],
      };
    }
  }

  return next;
}

/** Merge the streamed paths with the committed ones, streamed first. */
export function streamingPaths(streaming: StreamingFiles, committed: readonly string[]): string[] {
  const merged = [...streaming.order];
  for (const path of committed) if (!merged.includes(path)) merged.push(path);
  return merged;
}
