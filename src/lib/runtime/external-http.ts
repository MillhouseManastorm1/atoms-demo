import { AppError } from '@/lib/errors';
import { externalAgentToken, externalAgentUrl, llmTimeoutMs } from '@/lib/env';
import type { AgentRunInput, AgentRunOutput, AgentRuntime, RuntimeStreamEvent } from './types';

/**
 * External-agent adapter (supplementary plan §6).
 *
 * Deliberately thin: `POST {EXTERNAL_AGENT_URL}/v1/runs` with the `AgentRunInput`
 * as the body, then consume one `RuntimeStreamEvent` per NDJSON line and stop at
 * `{"type":"result","data":AgentRunOutput}`. Swapping OpenHands / LangGraph / a
 * Python service in later needs no change to the control plane or the UI.
 *
 * The external agent never touches this database: its `changedFiles` come back
 * here and go through the very same `validateProjectFiles` + `appendVersionInTx`
 * path the built-in runtimes use.
 */

const KNOWN_EVENT_TYPES = new Set([
  'agent.switch',
  'plan',
  'assistant.message',
  'file.start',
  'file.delta',
  'file.end',
  'retry',
]);

export class ExternalHttpRuntime implements AgentRuntime {
  readonly name = 'external' as const;

  async run(
    input: AgentRunInput,
    emit: (event: RuntimeStreamEvent) => void,
    signal: AbortSignal,
  ): Promise<AgentRunOutput> {
    const baseUrl = externalAgentUrl();
    if (baseUrl.length === 0) {
      throw new AppError('UPSTREAM_FAILED', 'EXTERNAL_AGENT_URL is not configured (AGENT_RUNTIME=external).');
    }

    const timeoutSignal = AbortSignal.timeout(llmTimeoutMs());
    const combined = AbortSignal.any([signal, timeoutSignal]);

    let response: Response;
    try {
      response = await fetch(`${baseUrl.replace(/\/+$/, '')}/v1/runs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/x-ndjson',
          'X-Request-Id': input.requestId,
          ...(externalAgentToken().length > 0
            ? { Authorization: `Bearer ${externalAgentToken()}` }
            : {}),
        },
        body: JSON.stringify(input),
        signal: combined,
      });
    } catch (err) {
      throw new AppError(
        'UPSTREAM_FAILED',
        `External agent request failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!response.ok || !response.body) {
      const body = await response.text().catch(() => '');
      throw new AppError(
        'UPSTREAM_FAILED',
        `External agent returned ${response.status}: ${body.slice(0, 300) || response.statusText}`,
      );
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let result: AgentRunOutput | null = null;

    const handleLine = (line: string): void => {
      const trimmed = line.trim();
      if (trimmed.length === 0) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new AppError('UPSTREAM_FAILED', `External agent emitted a non-JSON line: ${trimmed.slice(0, 160)}`);
      }
      const frame = parsed as { type?: unknown; data?: unknown };
      if (frame.type === 'result') {
        const data = frame.data as AgentRunOutput | undefined;
        if (!data || (data.outcome !== 'chat_only' && data.outcome !== 'files_updated')) {
          throw new AppError('UPSTREAM_FAILED', 'External agent result frame carried no valid AgentRunOutput.');
        }
        result = data;
        return;
      }
      if (typeof frame.type !== 'string' || !KNOWN_EVENT_TYPES.has(frame.type)) {
        // Forward-compatible: unknown event types are ignored, never fatal.
        return;
      }
      emit(parsed as RuntimeStreamEvent);
    };

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        handleLine(line);
        newline = buffer.indexOf('\n');
      }
    }
    if (buffer.trim().length > 0) handleLine(buffer);

    if (!result) {
      throw new AppError('UPSTREAM_FAILED', 'External agent stream ended without a {"type":"result"} line.');
    }
    if (signal.aborted) throw new AppError('UPSTREAM_FAILED', 'Run aborted by the client.');
    return result;
  }
}
