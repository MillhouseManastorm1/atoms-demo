import { AppError } from '@/lib/errors';
import {
  llmApiKey,
  llmBaseUrl,
  llmCoderModel,
  llmMaxTokens,
  llmPlannerModel,
  llmTemperature,
  llmTimeoutMs,
} from '@/lib/env';
import { buildContext, type ContextBundle } from './context';
import {
  asString,
  asStringArray,
  extractJsonObject,
  streamChatCompletion,
  type LlmMessage,
} from './llm-client';
import { AtomsStreamParser, mergeAndValidate, type ParseResult } from './parser';
import {
  alexSystemPrompt,
  buildAlexUserPrompt,
  buildRetryUserPrompt,
  mikeIntentSystemPrompt,
  mikeTeamSystemPrompt,
  type RetryHint,
} from './prompts';
import {
  addUsage,
  EMPTY_USAGE,
  type AgentRunInput,
  type AgentRunOutput,
  type AgentRuntime,
  type RuntimeStreamEvent,
  type RuntimeUsage,
} from './types';

/**
 * Built-in Multi-Agent runtime (supplementary plan §4.1).
 *
 * Four execution paths, one of which (`prompt`) branches again on mode:
 *   prompt  x engineer -> light intent check, then Alex streams the change
 *   prompt  x team     -> Mike writes a brief, Alex codes against that brief
 *   resolve            -> Alex only, minimal fix for one runtime error
 *   visual_edit        -> Alex only, one selected element
 *
 * The runtime never writes to the database. It parses, merges and validates, and
 * hands `changedFiles` back to the control plane — which validates again and
 * commits inside the row-locked transaction.
 */

export type LlmChannel = {
  baseUrl: string;
  apiKey: string;
  plannerModel: string;
  coderModel: string;
  maxTokens: number;
  temperature: number;
  timeoutMs: number;
};

export function resolveChannel(): LlmChannel {
  const baseUrl = llmBaseUrl();
  const apiKey = llmApiKey();
  if (baseUrl.length === 0 || apiKey.length === 0) {
    throw new AppError(
      'UPSTREAM_FAILED',
      'The model channel is not configured: set LLM_BASE_URL and LLM_API_KEY on the server (AGENT_RUNTIME=direct).',
    );
  }
  const plannerModel = llmPlannerModel();
  const coderModel = llmCoderModel();
  if (plannerModel.length === 0 || coderModel.length === 0) {
    throw new AppError('UPSTREAM_FAILED', 'LLM_MODEL is not configured on the server.');
  }
  return {
    baseUrl,
    apiKey,
    plannerModel,
    coderModel,
    maxTokens: llmMaxTokens(),
    temperature: llmTemperature(),
    timeoutMs: llmTimeoutMs(),
  };
}

type MikeBrief = {
  intent: 'build' | 'chat';
  reply?: string;
  brief?: string;
  targetFiles: string[];
  designNotes?: string;
  acceptanceChecklist: string[];
  /** Mike's raw text, kept so an unparseable answer still reaches Alex. */
  raw: string;
};

type UsageAccumulator = {
  readonly usage: RuntimeUsage;
  add: (next: Partial<RuntimeUsage> | undefined) => void;
};

function usageAccumulator(): UsageAccumulator {
  const state = { usage: { ...EMPTY_USAGE } as RuntimeUsage };
  return {
    get usage(): RuntimeUsage {
      return state.usage;
    },
    add: (next) => {
      state.usage = addUsage(state.usage, next);
    },
  };
}

function assertNotAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new AppError('UPSTREAM_FAILED', 'Run aborted by the client.');
}

export class DirectLlmRuntime implements AgentRuntime {
  readonly name = 'direct' as const;

  async run(
    input: AgentRunInput,
    emit: (event: RuntimeStreamEvent) => void,
    signal: AbortSignal,
  ): Promise<AgentRunOutput> {
    const channel = resolveChannel();
    const usage = usageAccumulator();
    assertNotAborted(signal);

    if (input.trigger === 'prompt' && input.mode === 'engineer') {
      emit({ type: 'agent.switch', agent: 'Mike', role: 'Team Leader' });
      const brief = await this.askMike(channel, input, 'engineer', signal, usage);
      if (brief.intent === 'chat') {
        const reply = brief.reply ?? brief.raw ?? 'Mike decided this message needs no code change.';
        emit({ type: 'assistant.message', agent: 'Mike', text: reply, halt: true });
        return { outcome: 'chat_only', agent: 'Mike', reply, usage: usage.usage };
      }
      emit({ type: 'agent.switch', agent: 'Alex', role: 'Engineer' });
      return this.streamEngineer(channel, input, emit, signal, usage, {
        targetFiles: brief.targetFiles,
      });
    }

    if (input.trigger === 'prompt' && input.mode === 'team') {
      emit({ type: 'agent.switch', agent: 'Mike', role: 'Team Leader' });
      const brief = await this.askMike(channel, input, 'team', signal, usage);
      if (brief.intent === 'chat') {
        const reply = brief.reply ?? brief.raw ?? 'Mike decided this message needs no code change.';
        emit({ type: 'assistant.message', agent: 'Mike', text: reply, halt: true });
        return { outcome: 'chat_only', agent: 'Mike', reply, usage: usage.usage };
      }
      // The brief is a real artefact: it goes to the client, into the stored
      // message and into Alex's prompt.
      // Only a parsed brief may reach Alex (and the Plan card). A truncated
      // planner answer used to be forwarded verbatim as "Mike's brief", which
      // showed raw JSON in the UI and told Alex nothing; an absent brief is the
      // honest state and Alex then works from the user's request alone.
      const planText = brief.brief ?? '';
      if (planText.length > 0) emit({ type: 'plan', agent: 'Mike', text: planText });
      emit({ type: 'agent.switch', agent: 'Alex', role: 'Engineer' });
      const output = await this.streamEngineer(channel, input, emit, signal, usage, {
        brief: planText,
        targetFiles: brief.targetFiles,
        designNotes: brief.designNotes,
        acceptanceChecklist: brief.acceptanceChecklist,
      });
      if (output.outcome === 'files_updated') output.planText = planText;
      return output;
    }

    // resolve / visual_edit: straight to the Engineer, no intent classification.
    emit({ type: 'agent.switch', agent: 'Alex', role: 'Engineer' });
    return this.streamEngineer(
      channel,
      input,
      emit,
      signal,
      usage,
      input.trigger === 'resolve'
        ? { targetFiles: input.runtimeError?.source ? [input.runtimeError.source] : [] }
        : { targetFiles: [] },
    );
  }

  /** Stage 1: Mike's routing decision (and, in team mode, the brief). */
  private async askMike(
    channel: LlmChannel,
    input: AgentRunInput,
    mode: 'engineer' | 'team',
    signal: AbortSignal,
    usage: UsageAccumulator,
  ): Promise<MikeBrief> {
    const context = buildContext({
      files: input.currentFiles,
      messages: input.recentMessages,
      versions: input.versionHistory,
    });

    const messages: LlmMessage[] = [
      { role: 'system', content: mode === 'team' ? mikeTeamSystemPrompt() : mikeIntentSystemPrompt() },
      {
        role: 'user',
        content: [
          `Project mode: ${input.mode}`,
          `Existing files: ${Object.keys(input.currentFiles).join(', ') || '(none)'}`,
          context.conversationSection ? `Conversation so far:\n${context.conversationSection}` : '',
          `User message:\n${input.prompt}`,
        ]
          .filter((part) => part.length > 0)
          .join('\n\n'),
      },
    ];

    const result = await streamChatCompletion({
      baseUrl: channel.baseUrl,
      apiKey: channel.apiKey,
      model: channel.plannerModel,
      messages,
      // M4: 1600 cut Mike's brief mid-JSON on any rich request (measured: a
      // showcase build produced a truncated `brief` plus a truncated
      // `acceptanceChecklist`, so `extractJsonObject` failed and Alex received
      // the raw JSON instead of a spec). The planner only writes prose, so the
      // ceiling is raised — it is a cap, not a consumption.
      maxTokens: Math.min(channel.maxTokens, 4000),
      temperature: channel.temperature,
      timeoutMs: channel.timeoutMs,
      signal,
      sessionId: input.projectId,
    });
    usage.add(result.usage);

    const parsed = extractJsonObject(result.text);
    const intentRaw = asString(parsed?.intent)?.toLowerCase();
    const intent: 'build' | 'chat' = intentRaw === 'chat' ? 'chat' : 'build';

    return {
      intent,
      reply: asString(parsed?.reply),
      brief: asString(parsed?.brief),
      targetFiles: asStringArray(parsed?.targetFiles, 8).filter((path) => path in input.currentFiles || path.endsWith('.html')),
      designNotes: asString(parsed?.designNotes),
      acceptanceChecklist: asStringArray(parsed?.acceptanceChecklist, 8),
      raw: result.text.trim(),
    };
  }

  /** Stage 2: Alex streams the change, with exactly one automatic retry. */
  private async streamEngineer(
    channel: LlmChannel,
    input: AgentRunInput,
    emit: (event: RuntimeStreamEvent) => void,
    signal: AbortSignal,
    usage: UsageAccumulator,
    brief: {
      brief?: string;
      targetFiles?: string[];
      designNotes?: string;
      acceptanceChecklist?: string[];
    },
  ): Promise<AgentRunOutput> {
    const focusPaths = brief.targetFiles?.filter((path) => path in input.currentFiles) ?? [];
    const context: ContextBundle = buildContext({
      files: input.currentFiles,
      focusPaths,
      messages: input.recentMessages,
      versions: input.versionHistory,
    });

    const system: LlmMessage = { role: 'system', content: alexSystemPrompt(input) };
    const userText = buildAlexUserPrompt({
      input,
      context,
      brief: brief.brief,
      targetFiles: brief.targetFiles,
      designNotes: brief.designNotes,
      acceptanceChecklist: brief.acceptanceChecklist,
    });

    const first = await this.attempt(
      channel,
      [system, { role: 'user', content: userText }],
      emit,
      signal,
      usage,
      input.projectId,
    );
    let accepted = evaluate(first, input.currentFiles);
    if (accepted.ok) return this.buildOutput(input, first, brief, usage);

    const reason = accepted.reason;
    // The retry event carries the diagnosis so the card evidence shows *why* the
    // first answer was rejected (truncation vs. protocol vs. validation).
    emit({ type: 'retry', reason, attempt: 1 });

    // Only the diagnosis and a short excerpt of the rejected answer go back
    // (§4.2: "校验错误 + 原始输出摘要"), not the whole rejected body: re-sending
    // ~15KB of a file that was itself cut off by the output ceiling would spend
    // the retry's budget on input instead of on the corrected file.
    const retryMessages: LlmMessage[] = [
      system,
      { role: 'user', content: userText },
      { role: 'user', content: buildRetryUserPrompt(reason, first.text, accepted.hint) },
    ];
    const second = await this.attempt(
      channel,
      retryMessages,
      emit,
      signal,
      usage,
      input.projectId,
    );
    accepted = evaluate(second, input.currentFiles);
    if (!accepted.ok) {
      throw new AppError(
        'UPSTREAM_FAILED',
        `The model output could not be accepted after one retry: ${accepted.reason}`,
      );
    }
    return this.buildOutput(input, second, brief, usage);
  }

  private async attempt(
    channel: LlmChannel,
    messages: LlmMessage[],
    emit: (event: RuntimeStreamEvent) => void,
    signal: AbortSignal,
    usage: UsageAccumulator,
    sessionId: string,
  ): Promise<AttemptResult> {
    const startedAt = Date.now();
    const parser = new AtomsStreamParser({
      onEvent: (event) => {
        if (event.type === 'plan') emit({ type: 'plan', agent: 'Alex', text: event.text });
        else if (event.type === 'file.start') emit({ type: 'file.start', path: event.path });
        else if (event.type === 'file.delta') emit({ type: 'file.delta', path: event.path, chunk: event.chunk });
        else if (event.type === 'file.end') emit({ type: 'file.end', path: event.path, bytes: event.bytes });
      },
    });

    const result = await streamChatCompletion({
      baseUrl: channel.baseUrl,
      apiKey: channel.apiKey,
      model: channel.coderModel,
      messages,
      maxTokens: channel.maxTokens,
      temperature: channel.temperature,
      timeoutMs: channel.timeoutMs,
      signal,
      sessionId,
      onDelta: (delta) => parser.push(delta),
    });
    usage.add(result.usage);

    assertNotAborted(signal);
    return {
      text: result.text,
      parse: parser.finish(),
      finishReason: result.finishReason,
      elapsedMs: Date.now() - startedAt,
    };
  }

  private buildOutput(
    input: AgentRunInput,
    attempt: AttemptResult,
    brief: { brief?: string },
    usage: UsageAccumulator,
  ): AgentRunOutput {
    const summary = attempt.parse.summary.length > 0 ? attempt.parse.summary : 'Files updated.';
    const suggestions =
      attempt.parse.suggestions.length === 3
        ? attempt.parse.suggestions
        : [
            'Add a dark mode toggle',
            'Make the layout responsive on mobile',
            'Add one more example section',
          ];

    return {
      outcome: 'files_updated',
      agent: 'Alex',
      summary,
      versionLabel: `AI · ${input.prompt.replace(/\s+/g, ' ').trim().slice(0, 48) || 'Update'}`,
      suggestions,
      planText: brief.brief,
      changedFiles: attempt.parse.files,
      usage: usage.usage,
    };
  }
}

/** One streamed Engineer answer, plus what the transport said about it. */
type AttemptResult = {
  text: string;
  parse: ParseResult;
  finishReason: string | null;
  elapsedMs: number;
};

/** Parse + merge + validate against the real current VFS, one accept/reject decision. */
function evaluate(
  attempt: AttemptResult,
  currentFiles: Record<string, string>,
): { ok: true } | { ok: false; reason: string; hint: RetryHint } {
  const diag = `output ${attempt.text.length} chars, finish_reason=${attempt.finishReason ?? 'unknown'}, ${attempt.elapsedMs}ms`;
  const truncated = attempt.finishReason === 'length';

  if (attempt.parse.errors.length > 0) {
    return {
      ok: false,
      reason: `${attempt.parse.errors.join('; ')} (${diag})`,
      hint: truncated ? 'truncated' : 'validation',
    };
  }
  if (Object.keys(attempt.parse.files).length === 0) {
    return {
      ok: false,
      reason: `the answer contained no <atoms_file> block (${diag})`,
      // No block at all after a full answer is a protocol miss; an empty answer
      // at the output ceiling means the reasoning ate the budget.
      hint: truncated ? 'truncated' : 'protocol',
    };
  }
  const merged = mergeAndValidate(currentFiles, attempt.parse.files);
  if (!merged.ok) return { ok: false, reason: `${merged.message} (${diag})`, hint: 'validation' };
  return { ok: true };
}
