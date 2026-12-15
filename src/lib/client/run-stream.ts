import type { RunEvent } from '@/lib/types';

/**
 * NDJSON consumer for `POST /api/projects/:id/runs`.
 *
 * M1 keeps the M0 mock producer unchanged; the client still parses a real line
 * stream (one JSON object per line) and hands every event to the caller, with
 * Stop implemented as an AbortSignal that closes the connection immediately.
 */

export type RunStreamHandlers = {
  onEvent: (event: RunEvent) => void;
};

export async function streamRun(
  projectId: string,
  prompt: string,
  signal: AbortSignal,
  handlers: RunStreamHandlers,
): Promise<void> {
  const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/runs`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify({ prompt, trigger: 'prompt' }),
    signal,
  });

  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => '');
    throw new Error(text.slice(0, 400) || `Run failed with status ${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line.length > 0) {
        try {
          handlers.onEvent(JSON.parse(line) as RunEvent);
        } catch {
          // A malformed line is surfaced as an event rather than swallowed.
          handlers.onEvent({ type: 'client.parse_error', raw: line.slice(0, 200) });
        }
      }
      newline = buffer.indexOf('\n');
    }
  }

  const tail = buffer.trim();
  if (tail.length > 0) {
    try {
      handlers.onEvent(JSON.parse(tail) as RunEvent);
    } catch {
      handlers.onEvent({ type: 'client.parse_error', raw: tail.slice(0, 200) });
    }
  }
}
