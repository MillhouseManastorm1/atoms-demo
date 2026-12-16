import { describe, expect, it } from 'vitest';
import {
  EMPTY_STREAMING,
  isStreamingEvent,
  reduceStreaming,
  streamingPaths,
} from '@/lib/client/streaming';
import type { RunEvent } from '@/lib/types';

/**
 * The streaming reducer is what makes the Code panel show real deltas during a
 * run. The batching in `WorkspaceApp` only decides WHEN to fold — never what a
 * fold means — so these assertions cover both the live 80 ms window and a single
 * flush of the whole buffer.
 */
describe('reduceStreaming', () => {
  it('accumulates deltas per path and tracks the file being written', () => {
    const events: RunEvent[] = [
      { type: 'file.start', path: 'index.html' },
      { type: 'file.delta', path: 'index.html', chunk: '<!doctype ' },
      { type: 'file.delta', path: 'index.html', chunk: 'html>' },
      { type: 'file.start', path: 'app.js' },
      { type: 'file.delta', path: 'app.js', chunk: 'const a = 1;' },
    ];
    const state = reduceStreaming(EMPTY_STREAMING, events);
    expect(state.order).toEqual(['index.html', 'app.js']);
    expect(state.contents['index.html']).toBe('<!doctype html>');
    expect(state.contents['app.js']).toBe('const a = 1;');
    expect(state.activePath).toBe('app.js');
    expect(state.done).toEqual([]);
  });

  it('is order-sensitive: a delta before its start still lands', () => {
    const state = reduceStreaming(EMPTY_STREAMING, [
      { type: 'file.delta', path: 'a.css', chunk: 'body{}' },
    ]);
    expect(state.contents['a.css']).toBe('body{}');
    expect(state.order).toEqual(['a.css']);
  });

  it('marks a file done on file.end without losing its content', () => {
    const state = reduceStreaming(EMPTY_STREAMING, [
      { type: 'file.start', path: 'a.css' },
      { type: 'file.delta', path: 'a.css', chunk: 'body{}' },
      { type: 'file.end', path: 'a.css', bytes: 6 },
    ]);
    expect(state.done).toEqual(['a.css']);
    expect(state.contents['a.css']).toBe('body{}');
  });

  it('does not duplicate a path that starts twice', () => {
    const state = reduceStreaming(EMPTY_STREAMING, [
      { type: 'file.start', path: 'a.css' },
      { type: 'file.end', path: 'a.css' },
      { type: 'file.start', path: 'a.css' },
    ]);
    expect(state.order).toEqual(['a.css']);
  });

  it('resets on version.created, because the committed files become the truth', () => {
    const state = reduceStreaming(EMPTY_STREAMING, [
      { type: 'file.start', path: 'a.css' },
      { type: 'file.delta', path: 'a.css', chunk: 'body{}' },
      { type: 'version.created', number: 3 },
      { type: 'file.delta', path: 'b.css', chunk: 'p{}' },
    ]);
    expect(state.order).toEqual(['b.css']);
    expect(state.contents['a.css']).toBeUndefined();
  });

  it('ignores events without a path and unrelated event types', () => {
    const state = reduceStreaming(EMPTY_STREAMING, [
      { type: 'heartbeat' },
      { type: 'agent.switch', agent: 'Mike' },
      { type: 'file.delta', chunk: 'orphan' },
    ]);
    // Same reference on purpose: an ignored batch must not churn React state.
    expect(state).toBe(EMPTY_STREAMING);
  });
});

describe('isStreamingEvent', () => {
  it('accepts exactly the three content events', () => {
    expect(isStreamingEvent({ type: 'file.start' })).toBe(true);
    expect(isStreamingEvent({ type: 'file.delta' })).toBe(true);
    expect(isStreamingEvent({ type: 'file.end' })).toBe(true);
    expect(isStreamingEvent({ type: 'version.created' })).toBe(false);
    expect(isStreamingEvent({ type: 'heartbeat' })).toBe(false);
  });
});

describe('streamingPaths', () => {
  it('puts streamed paths first and keeps committed ones that are not streaming', () => {
    const state = reduceStreaming(EMPTY_STREAMING, [
      { type: 'file.start', path: 'new.js' },
      { type: 'file.delta', path: 'new.js', chunk: 'x' },
    ]);
    expect(streamingPaths(state, ['index.html', 'new.js'])).toEqual(['new.js', 'index.html']);
  });
});
