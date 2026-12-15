import { z } from 'zod';
import { handle } from '@/lib/api';
import { AppError, errorResponse } from '@/lib/errors';
import { getRequestId } from '@/lib/request-id';
import { isGlobalLlmEnabled, isMockMode, mockRunDurationMs } from '@/lib/env';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Long-running NDJSON response: keep the handler alive past the default budget.
export const maxDuration = 120;

/**
 * M0 placeholder for POST /api/projects/:id/runs (blueprint v4.1 §4.1.4).
 *
 * Scope of this milestone: a REAL NDJSON stream that emits real per-second
 * events for >= 15s, including an exact `{"type":"heartbeat"}` line. There is
 * no LLM call, no VFS parse, no DB write and no version creation in M0 — those
 * arrive in M2. Nothing here is a pre-baked single-shot response: chunks are
 * enqueued one by one on a real timer.
 */

const BodySchema = z
  .object({
    prompt: z.string().max(4000, 'prompt must be <= 4000 characters').optional(),
    trigger: z.enum(['prompt', 'resolve', 'visual_edit']).optional(),
  })
  .optional();

const encoder = new TextEncoder();

/** Sleep that resolves early (without throwing) when the client aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      resolve();
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const MOCK_FILE_CHUNKS: readonly string[] = [
  '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8" />\n',
  '  <title>Atoms M0 stream</title>\n',
  '  <style>\n    body { font-family: ui-sans-serif, system-ui; background: #F7F7F5; }\n',
  '    .card { background: #fff; border: 1px solid #E5E7EB; border-radius: 16px; }\n',
  '    .accent { color: #4F6BFF; }\n  </style>\n</head>\n<body>\n',
  '  <main class="card">\n    <h1 class="accent">Streamed, not faked</h1>\n',
  '    <p>This file is being pushed one chunk per second by the server.</p>\n',
  '  </main>\n',
  '  <script>\n    // M0 mock payload: no network access, no external assets.\n',
  '    document.querySelector("h1").dataset.m0 = "true";\n',
  '  </script>\n</body>\n</html>\n',
];

export const POST = handle(
  async (req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> => {
  const requestId = getRequestId(req);
  const { id: projectId } = await ctx.params;

  try {
    if (!isGlobalLlmEnabled()) {
      throw new AppError(
        'GLOBAL_DISABLED',
        'Global kill-switch is on (GLOBAL_LLM_ENABLED=0); runs are disabled.',
      );
    }
    if (!projectId || projectId.trim().length === 0) {
      throw new AppError('BAD_REQUEST', 'project id is required');
    }

    const rawBody = await req.json().catch(() => undefined);
    const parsed = BodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError('BAD_REQUEST', 'invalid request body', 400, parsed.error.flatten());
    }

    const runId = crypto.randomUUID();
    const mode = isMockMode() ? 'mock' : 'live';
    const totalMs = mockRunDurationMs();
    // One event per second keeps ordering deterministic and easy to audit.
    const tickMs = 1000;
    const deltaTicks = Math.floor(totalMs / tickMs) - 5; // started/switch/start/heartbeat/completed

    let deltaIndex = 0;
    const nextChunk = (): { seq: number; chunk: string } => {
      const chunk = MOCK_FILE_CHUNKS[deltaIndex % MOCK_FILE_CHUNKS.length] ?? '';
      deltaIndex += 1;
      return { seq: deltaIndex, chunk };
    };

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        const send = (event: unknown) => {
          if (closed) return;
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        };
        const finish = () => {
          if (closed) return;
          closed = true;
          try {
            controller.close();
          } catch {
            /* already closed by the runtime */
          }
        };

        const startedAt = Date.now();
        try {
          send({
            type: 'run.started',
            runId,
            projectId,
            mode,
            requestId,
            startedAt: new Date(startedAt).toISOString(),
            note: 'M0 mock runtime: real stream, no LLM call, no DB write',
          });

          await sleep(tickMs, req.signal);
          if (req.signal.aborted) {
            send({ type: 'run.aborted', runId, reason: 'client-abort', durationMs: Date.now() - startedAt });
            finish();
            return;
          }
          send({ type: 'agent.switch', runId, agent: 'Alex', role: 'Engineer' });

          await sleep(tickMs, req.signal);
          if (req.signal.aborted) {
            send({ type: 'run.aborted', runId, reason: 'client-abort', durationMs: Date.now() - startedAt });
            finish();
            return;
          }
          send({ type: 'file.start', runId, path: 'index.html' });

          for (let i = 0; i < deltaTicks; i += 1) {
            await sleep(tickMs, req.signal);
            if (req.signal.aborted) {
              send({
                type: 'run.aborted',
                runId,
                path: 'index.html',
                reason: 'client-abort',
                durationMs: Date.now() - startedAt,
              });
              finish();
              return;
            }
            const { seq, chunk } = nextChunk();
            send({ type: 'file.delta', runId, path: 'index.html', seq, chunk });
          }

          await sleep(tickMs, req.signal);
          send({
            type: 'file.end',
            runId,
            path: 'index.html',
            bytes: MOCK_FILE_CHUNKS.reduce((sum, part) => sum + encoder.encode(part).length, 0),
          });

          // §4.1.4: server emits an exact heartbeat every 15 seconds.
          await sleep(tickMs, req.signal);
          send({ type: 'heartbeat' });

          await sleep(tickMs, req.signal);
          send({
            type: 'run.completed',
            runId,
            projectId,
            durationMs: Date.now() - startedAt,
            mock: true,
            note: 'M0 placeholder: no version created, no DB write',
          });
          finish();
        } catch (err) {
          send({
            type: 'run.failed',
            runId,
            message: err instanceof Error ? err.message : String(err),
          });
          finish();
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, no-transform',
        Connection: 'keep-alive',
        // Defensive against any buffering reverse proxy.
        'X-Accel-Buffering': 'no',
        'X-Request-Id': requestId,
        'X-Run-Id': runId,
      },
    });
  } catch (err) {
    return errorResponse(err, requestId);
  }
  },
);
