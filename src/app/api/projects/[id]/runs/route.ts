import { z } from 'zod';
import { handle } from '@/lib/api';
import { requireWorkspaceId } from '@/lib/auth/workspace';
import { appendMessages, appendVersionInTx, getProjectDetail } from '@/lib/db/projects';
import { AppError } from '@/lib/errors';
import { getRequestId } from '@/lib/request-id';
import { mergeAndValidate } from '@/lib/runtime/parser';
import { resolveRuntime } from '@/lib/runtime/registry';
import { runtimeGuard } from '@/lib/runtime/guard';
import {
  computeErrorSignature,
  SELECTED_ELEMENT_HTML_LIMIT,
  type AgentRunInput,
  type ResolveErrorPayload,
  type RunTrigger,
  type RuntimeStreamEvent,
  type SelectedElementPayload,
} from '@/lib/runtime/types';
import type { RunEvent } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// A real multi-agent run (Mike brief + Alex streaming) can exceed the default.
export const maxDuration = 300;

/**
 * POST /api/projects/:id/runs — the control plane (supplementary plan §1 / §7).
 *
 * Order is the contract:
 *   auth + ownership -> guard -> read VFS -> runtime -> stream -> validate ->
 *   atomic commit -> `version.created` -> `run.completed`.
 *
 * Two properties are load-bearing and easy to lose:
 *  - `version.created` is emitted only after `appendVersionInTx` returned, so the
 *    event can never advertise a version that is not in PostgreSQL;
 *  - a failed or aborted run writes no version at all, so the previous good
 *    version stays exactly where it was.
 *
 * The handler depends on the `AgentRuntime` abstraction only: it never learns
 * whether the answer came from the deterministic runtime, the built-in Mike+Alex
 * pair or an external agent service.
 */

const HEARTBEAT_MS = 15_000;

const BodySchema = z.object({
  prompt: z.string().max(4000, 'prompt must be <= 4000 characters').optional(),
  trigger: z.enum(['prompt', 'resolve', 'visual_edit']).optional(),
  runtimeError: z
    .object({
      message: z.string().min(1).max(4000),
      source: z.string().max(500).optional(),
      line: z.number().int().nonnegative().optional(),
      column: z.number().int().nonnegative().optional(),
      stack: z.string().max(8000).optional(),
    })
    .optional(),
  selectedElement: z
    .object({
      selector: z.string().min(1).max(500),
      tagName: z.string().min(1).max(64),
      textContent: z.string().max(4000).optional(),
      outerHTML: z.string().max(20_000).optional(),
    })
    .optional(),
});

type RouteContext = { params: Promise<{ id: string }> };

const encoder = new TextEncoder();

/** Client IP for the sliding window; the transport may not expose one. */
function clientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first && first.length > 0) return first;
  }
  const real = req.headers.get('x-real-ip');
  if (real && real.trim().length > 0) return real.trim();
  return 'unknown';
}

export const POST = handle(async (req: Request, ctx: RouteContext) => {
  const requestId = getRequestId(req);
  const { id: projectId } = await ctx.params;
  const workspaceId = await requireWorkspaceId(req);

  const rawBody = await req.json().catch(() => undefined);
  const parsed = BodySchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    throw new AppError('BAD_REQUEST', 'invalid request body', 400, parsed.error.flatten());
  }

  const trigger: RunTrigger = parsed.data.trigger ?? 'prompt';
  const prompt = (parsed.data.prompt ?? '').trim();

  if (trigger === 'prompt' && prompt.length === 0) {
    throw new AppError('BAD_REQUEST', 'prompt is required for a prompt run');
  }
  if (trigger === 'resolve' && !parsed.data.runtimeError) {
    throw new AppError('BAD_REQUEST', 'runtimeError is required for a resolve run');
  }
  if (trigger === 'visual_edit' && !parsed.data.selectedElement) {
    throw new AppError('BAD_REQUEST', 'selectedElement is required for a visual_edit run');
  }

  // Ownership check doubles as the NOT_FOUND gate for foreign project ids.
  const detail = await getProjectDetail(workspaceId, projectId);

  const runtimeError: ResolveErrorPayload | undefined = parsed.data.runtimeError
    ? {
        signature: computeErrorSignature(parsed.data.runtimeError),
        message: parsed.data.runtimeError.message,
        source: parsed.data.runtimeError.source,
        line: parsed.data.runtimeError.line,
        column: parsed.data.runtimeError.column,
        stack: parsed.data.runtimeError.stack,
      }
    : undefined;

  const selectedElement: SelectedElementPayload | undefined = parsed.data.selectedElement
    ? {
        selector: parsed.data.selectedElement.selector,
        tagName: parsed.data.selectedElement.tagName,
        textContent: parsed.data.selectedElement.textContent ?? '',
        outerHTML: (parsed.data.selectedElement.outerHTML ?? '').slice(0, SELECTED_ELEMENT_HTML_LIMIT),
      }
    : undefined;

  // Guard: every check runs synchronously; the lease is released in `finally`.
  const lease = runtimeGuard.acquire({
    workspaceId,
    ip: clientIp(req),
    trigger,
    projectId,
    errorSignature: runtimeError?.signature,
  });

  const agentRuntime = resolveRuntime();
  const runId = crypto.randomUUID();
  const startedAt = Date.now();

  const input: AgentRunInput = {
    runId,
    requestId,
    workspaceId,
    projectId,
    mode: detail.project.mode,
    trigger,
    prompt:
      trigger === 'prompt' ? prompt : prompt || runtimeError?.message || 'Apply the requested change.',
    currentFiles: detail.files,
    recentMessages: detail.messages.slice(-12),
    versionHistory: detail.versions,
    runtimeError,
    selectedElement,
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: RunEvent): void => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          closed = true;
        }
      };
      const close = (): void => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          /* already closed by the consumer */
        }
      };

      // 15s heartbeat so a proxy cannot silently drop a long run (§4.1.4).
      const heartbeat = setInterval(() => send({ type: 'heartbeat', runId }), HEARTBEAT_MS);

      // The user's Stop must reach the upstream request, not just this socket.
      const abortController = new AbortController();
      const onAbort = (): void => abortController.abort();
      if (req.signal.aborted) abortController.abort();
      else req.signal.addEventListener('abort', onAbort, { once: true });

      const recorded: RunEvent[] = [];
      const record = (event: RunEvent): RunEvent => {
        recorded.push(event);
        return event;
      };
      const emit = (event: RuntimeStreamEvent): void => {
        send(record({ ...event, runId }));
      };

      try {
        send(
          record({
            type: 'run.started',
            runId,
            projectId,
            mode: agentRuntime.name,
            trigger,
            requestId,
            startedAt: new Date(startedAt).toISOString(),
          }),
        );

        const output = await agentRuntime.run(input, emit, abortController.signal);
        runtimeGuard.recordUsage(output.usage.totalTokens);

        if (req.signal.aborted || abortController.signal.aborted) {
          send({
            type: 'run.aborted',
            runId,
            reason: 'client-abort',
            durationMs: Date.now() - startedAt,
          });
          return;
        }

        if (output.outcome === 'chat_only') {
          // No version, but the exchange still belongs to the project history.
          await appendMessages(projectId, [
            { role: 'user', content: prompt, events: [] },
            { role: 'assistant', agent: output.agent, content: output.reply, events: recorded },
          ]);
          runtimeGuard.recordResolveOutcome(projectId, runtimeError?.signature, true);
          send({
            type: 'run.completed',
            runId,
            projectId,
            outcome: 'chat_only',
            agent: output.agent,
            usage: output.usage,
            durationMs: Date.now() - startedAt,
          });
          return;
        }

        // Validate the merged VFS with exactly the rules manual saves obey.
        const merged = mergeAndValidate(
          input.currentFiles,
          output.changedFiles,
          output.deletedFiles ?? [],
        );
        if (!merged.ok) {
          runtimeGuard.recordResolveOutcome(projectId, runtimeError?.signature, false);
          await appendMessages(projectId, [
            { role: 'user', content: prompt, events: [] },
            { role: 'assistant', agent: output.agent, content: output.summary, events: recorded },
          ]).catch(() => undefined);
          send({
            type: 'run.failed',
            runId,
            code: 'UPSTREAM_FAILED',
            message: `Generated files were rejected by validation: ${merged.message}`,
            durationMs: Date.now() - startedAt,
          });
          return;
        }

        // Atomic commit: row lock -> MAX(number)+1 -> version + pointer + messages.
        const appended = await appendVersionInTx(workspaceId, projectId, {
          files: merged.files,
          source: 'ai',
          label: output.versionLabel,
          prompt,
          messages: ({ id: versionId, number }) => [
            { role: 'user', content: prompt, events: [] },
            {
              role: 'assistant',
              agent: output.agent,
              content: output.summary,
              events: [
                ...recorded,
                {
                  type: 'version.created',
                  runId,
                  versionId,
                  number,
                  source: 'ai',
                  label: output.versionLabel,
                  // Persisted so the composer can show the model's own three
                  // follow-ups after a reload, not just during the live stream.
                  suggestions: output.suggestions,
                },
              ],
            },
          ],
        });

        // Only now may we claim a version exists.
        send({
          type: 'version.created',
          runId,
          versionId: appended.version.id,
          number: appended.version.number,
          source: appended.version.source,
          label: appended.version.label,
          suggestions: output.suggestions,
          summary: output.summary,
          planText: output.planText ?? null,
        });

        runtimeGuard.recordResolveOutcome(projectId, runtimeError?.signature, true);

        send({
          type: 'run.completed',
          runId,
          projectId,
          outcome: 'files_updated',
          versionId: appended.version.id,
          versionNumber: appended.version.number,
          files: Object.keys(output.changedFiles),
          usage: output.usage,
          durationMs: Date.now() - startedAt,
        });
      } catch (err) {
        if (req.signal.aborted || abortController.signal.aborted) {
          send({
            type: 'run.aborted',
            runId,
            reason: 'client-abort',
            durationMs: Date.now() - startedAt,
          });
          return;
        }
        runtimeGuard.recordResolveOutcome(projectId, runtimeError?.signature, false);
        const appError = err instanceof AppError ? err : null;
        send({
          type: 'run.failed',
          runId,
          code: appError?.code ?? 'INTERNAL',
          message: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - startedAt,
        });
      } finally {
        clearInterval(heartbeat);
        req.signal.removeEventListener('abort', onAbort);
        lease.release();
        close();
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
      'X-Agent-Runtime': agentRuntime.name,
    },
  });
});
