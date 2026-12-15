import { ApiClientError } from '@/lib/client/api';
import type { ApiErrorBody, RunEvent } from '@/lib/types';

/**
 * NDJSON consumer for `POST /api/projects/:id/runs`.
 *
 * M1 keeps the M0 mock producer unchanged; the client still parses a real line
 * stream (one JSON object per line) and hands every event to the caller, with
 * Stop implemented as an AbortSignal that closes the connection immediately.
 *
 * M3 widens the body so the same transport carries `trigger: 'resolve'` plus the
 * captured runtime error, and *throws* a structured `ApiClientError` when the
 * request is rejected before streaming — the 409 from the §7.2-6 signature
 * circuit arrives that way, and the Issue Report needs its code (not just a
 * string) to show the "describe the fix manually" instruction.
 */

export type RunTrigger = 'prompt' | 'resolve' | 'visual_edit';

export type RuntimeErrorPayload = {
  message: string;
  source?: string;
  line?: number;
  column?: number;
  stack?: string;
};

export type SelectedElementPayload = {
  selector: string;
  tagName: string;
  textContent?: string;
  outerHTML?: string;
};

export type RunRequestBody = {
  prompt?: string;
  trigger?: RunTrigger;
  runtimeError?: RuntimeErrorPayload;
  /** Required by the server when `trigger` is `visual_edit` (§2 P1.5). */
  selectedElement?: SelectedElementPayload;
};

export type RunStreamHandlers = {
  onEvent: (event: RunEvent) => void;
};

function toPayload(body: string | RunRequestBody): RunRequestBody {
  return typeof body === 'string'
    ? { prompt: body, trigger: 'prompt' }
    : { trigger: 'prompt', ...body };
}

export async function streamRun(
  projectId: string,
  body: string | RunRequestBody,
  signal: AbortSignal,
  handlers: RunStreamHandlers,
): Promise<void> {
  const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/runs`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify(toPayload(body)),
    signal,
  });

  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => '');
    let parsed: ApiErrorBody | null = null;
    try {
      parsed = text.length > 0 ? (JSON.parse(text) as ApiErrorBody) : null;
    } catch {
      parsed = null;
    }
    throw new ApiClientError(
      response.status,
      parsed?.error?.code ?? 'INTERNAL',
      parsed?.error?.message ?? (text.slice(0, 400) || `Run failed with status ${response.status}`),
      parsed?.error?.requestId,
    );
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
