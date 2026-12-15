import { AppError } from '@/lib/errors';
import type { RuntimeUsage } from './types';

/**
 * Minimal OpenAI-compatible streaming client (supplementary plan §2/§5).
 *
 * Written against Node 22's native `fetch` on purpose: the upstream request has
 * to die the instant the user clicks Stop, and an `AbortSignal` threaded
 * straight into `fetch` is the only version of that promise which actually holds
 * (an SDK-owned socket with its own retry story is not). SSE frames are parsed
 * here so no dependency sits between the model and the parser.
 */

export type LlmMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

export type LlmStreamOptions = {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: LlmMessage[];
  maxTokens: number;
  temperature: number;
  timeoutMs: number;
  signal: AbortSignal;
  /**
   * Stable id for this conversation. The OpenCode Go gateway requires it in
   * `x-opencode-session` (routing + prompt caching) and rejects requests without
   * it: HTTP 400 `MissingSessionID`. One project == one conversation here.
   */
  sessionId?: string;
  /** Called for every content delta, in order. */
  onDelta?: (text: string) => void;
};

export type LlmResult = {
  text: string;
  usage: RuntimeUsage;
  /** `length` when the provider reported a truncated completion. */
  finishReason: string | null;
};

const EMPTY_USAGE: RuntimeUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

/**
 * Client identity sent upstream. The OpenCode Go gateway requires a real client
 * user agent (not a library default) and a stable per-conversation session id;
 * other OpenAI-compatible gateways ignore both headers. Both are overridable so a
 * different provider that uses its own session header can still work.
 */
const userAgent = (): string => (process.env.LLM_USER_AGENT ?? '').trim() || 'atoms-demo/0.1.0';
const sessionHeader = (): string => (process.env.LLM_SESSION_HEADER ?? '').trim() || 'x-opencode-session';

function normaliseUsage(raw: unknown): RuntimeUsage {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_USAGE };
  const value = raw as { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown };
  const promptTokens = Number(value.prompt_tokens ?? 0) || 0;
  const completionTokens = Number(value.completion_tokens ?? 0) || 0;
  const totalTokens = Number(value.total_tokens ?? promptTokens + completionTokens) || 0;
  return { promptTokens, completionTokens, totalTokens };
}

/** Endpoint join that tolerates a base URL with or without a trailing slash. */
export function chatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return `${trimmed}/chat/completions`;
}

export async function streamChatCompletion(options: LlmStreamOptions): Promise<LlmResult> {
  if (options.baseUrl.length === 0) {
    throw new AppError('UPSTREAM_FAILED', 'LLM_BASE_URL is not configured.');
  }
  if (options.apiKey.length === 0) {
    throw new AppError('UPSTREAM_FAILED', 'LLM_API_KEY is not configured.');
  }
  if (options.model.length === 0) {
    throw new AppError('UPSTREAM_FAILED', 'LLM_MODEL is not configured.');
  }
  if (options.signal.aborted) throw new AppError('UPSTREAM_FAILED', 'Run aborted before the LLM call.');

  // The timeout is an upstream ceiling, the caller's signal is the user's Stop.
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs);
  const signal = AbortSignal.any([options.signal, timeoutSignal]);

  let response: Response;
  try {
    response = await fetch(chatCompletionsUrl(options.baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${options.apiKey}`,
        // Gateways expect a real client identity, not a generic HTTP library.
        'User-Agent': userAgent(),
        ...(options.sessionId ? { [sessionHeader()]: options.sessionId } : {}),
      },
      body: JSON.stringify({
        model: options.model,
        messages: options.messages,
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: options.maxTokens,
        temperature: options.temperature,
      }),
      signal,
    });
  } catch (err) {
    throw upstreamError(err, options, timeoutSignal);
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new AppError(
      'UPSTREAM_FAILED',
      `LLM request failed with status ${response.status}: ${body.slice(0, 300) || response.statusText}`,
    );
  }
  if (!response.body) {
    throw new AppError('UPSTREAM_FAILED', 'LLM response had no body.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let usage: RuntimeUsage = { ...EMPTY_USAGE };
  let finishReason: string | null = null;

  const handleLine = (line: string): boolean => {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith(':')) return true;
    if (!trimmed.startsWith('data:')) return true;
    const payload = trimmed.slice('data:'.length).trim();
    if (payload === '[DONE]') return false;

    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return true; // a keep-alive or a provider-specific frame: ignore
    }

    const chunk = parsed as {
      choices?: Array<{ delta?: { content?: unknown }; finish_reason?: unknown }>;
      usage?: unknown;
    };
    if (chunk.usage) usage = normaliseUsage(chunk.usage);
    const choice = chunk.choices?.[0];
    if (choice?.finish_reason && typeof choice.finish_reason === 'string') {
      finishReason = choice.finish_reason;
    }
    const delta = choice?.delta?.content;
    if (typeof delta === 'string' && delta.length > 0) {
      text += delta;
      options.onDelta?.(delta);
    }
    return true;
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!handleLine(line)) {
          await reader.cancel().catch(() => undefined);
          return { text, usage, finishReason };
        }
        newline = buffer.indexOf('\n');
      }
    }
    if (buffer.trim().length > 0) handleLine(buffer);
  } catch (err) {
    throw upstreamError(err, options, timeoutSignal);
  }

  // Some gateways report usage only on the last frame; if none arrived, fall
  // back to a coarse estimate so the daily ledger still moves.
  if (usage.totalTokens === 0) {
    const promptChars = options.messages.reduce((sum, message) => sum + message.content.length, 0);
    usage = {
      promptTokens: Math.ceil(promptChars / 4),
      completionTokens: Math.ceil(text.length / 4),
      totalTokens: Math.ceil(promptChars / 4) + Math.ceil(text.length / 4),
    };
  }

  return { text, usage, finishReason };
}

function upstreamError(err: unknown, options: LlmStreamOptions, timeoutSignal: AbortSignal): AppError {
  if (options.signal.aborted) {
    return new AppError('UPSTREAM_FAILED', 'Run aborted by the client.');
  }
  if (timeoutSignal.aborted) {
    return new AppError('UPSTREAM_FAILED', `LLM request timed out after ${options.timeoutMs}ms.`);
  }
  const message = err instanceof Error ? err.message : String(err);
  return new AppError('UPSTREAM_FAILED', `LLM request failed: ${message}`);
}

/**
 * Lenient JSON-object extraction: models occasionally wrap JSON in fences or
 * add a sentence before it. Returns null when no object can be recovered.
 */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = text
    .replace(/^\s*```[a-zA-Z]*\s*/m, '')
    .replace(/```\s*$/m, '')
    .trim();

  const direct = tryParseObject(cleaned);
  if (direct) return direct;

  const start = cleaned.indexOf('{');
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < cleaned.length; index += 1) {
    const char = cleaned[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return tryParseObject(cleaned.slice(start, index + 1));
    }
  }
  return null;
}

function tryParseObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export function asStringArray(value: unknown, limit = 12): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .slice(0, limit);
}
