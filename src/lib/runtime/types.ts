import type { ChatMessage, ProjectMode, VersionSummary } from '@/lib/types';

/**
 * `AgentRuntime` contract (supplementary plan §3.1).
 *
 * Hard red lines this file encodes:
 *  - a runtime NEVER touches the database; it only emits events and returns
 *    `changedFiles` for the control plane to validate and commit;
 *  - `file.end` is emitted only after the parser closed the block and
 *    `normalizeFilePath` accepted the path;
 *  - `version.created` is not part of `RuntimeStreamEvent` at all — the control
 *    plane emits it after the PostgreSQL transaction commits.
 */

export type RunTrigger = 'prompt' | 'resolve' | 'visual_edit';

export const RUN_TRIGGERS: readonly RunTrigger[] = ['prompt', 'resolve', 'visual_edit'];

export type ResolveErrorPayload = {
  /** Server-side stable hash of the normalised message + source. */
  signature: string;
  message: string;
  source?: string;
  line?: number;
  column?: number;
  stack?: string;
};

export type SelectedElementPayload = {
  selector: string;
  tagName: string;
  textContent: string;
  /** Truncated to 2000 characters server-side. */
  outerHTML: string;
};

export type AgentRunInput = {
  runId: string;
  requestId: string;
  workspaceId: string;
  projectId: string;
  mode: ProjectMode;
  trigger: RunTrigger;
  prompt: string;
  currentFiles: Record<string, string>;
  recentMessages: ChatMessage[];
  versionHistory: VersionSummary[];
  runtimeError?: ResolveErrorPayload;
  selectedElement?: SelectedElementPayload;
};

export type RuntimeUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

/** Standardised event stream a runtime produces for the control plane. */
export type RuntimeStreamEvent =
  | { type: 'agent.switch'; agent: 'Mike' | 'Alex'; role: 'Team Leader' | 'Engineer' }
  | { type: 'plan'; agent: 'Mike' | 'Alex'; text: string }
  | { type: 'assistant.message'; agent: 'Mike' | 'Alex'; text: string; halt?: boolean }
  | { type: 'file.start'; path: string }
  | { type: 'file.delta'; path: string; chunk: string }
  | { type: 'file.end'; path: string; bytes: number }
  | { type: 'retry'; reason: string; attempt: number };

export type AgentRunOutput =
  | {
      /** Mike judged this a pure question: no file change, no new version. */
      outcome: 'chat_only';
      agent: 'Mike' | 'Alex';
      reply: string;
      usage: RuntimeUsage;
    }
  | {
      /** Incremental files for the control plane to merge, validate and commit. */
      outcome: 'files_updated';
      agent: 'Alex';
      summary: string;
      versionLabel: string;
      suggestions: string[];
      /** Team mode: Mike's real brief, persisted with the message. */
      planText?: string;
      changedFiles: Record<string, string>;
      deletedFiles?: string[];
      usage: RuntimeUsage;
    };

export interface AgentRuntime {
  readonly name: 'mock' | 'direct' | 'external';
  run(
    input: AgentRunInput,
    emit: (event: RuntimeStreamEvent) => void,
    signal: AbortSignal,
  ): Promise<AgentRunOutput>;
}

export const EMPTY_USAGE: RuntimeUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

/** Accumulates usage across the LLM calls a single run makes (Mike + Alex). */
export function addUsage(left: RuntimeUsage, right: Partial<RuntimeUsage> | undefined): RuntimeUsage {
  if (!right) return left;
  return {
    promptTokens: left.promptTokens + (right.promptTokens ?? 0),
    completionTokens: left.completionTokens + (right.completionTokens ?? 0),
    totalTokens: left.totalTokens + (right.totalTokens ?? 0),
  };
}

/** `outerHTML` is capped at 2000 characters before it ever reaches a prompt. */
export const SELECTED_ELEMENT_HTML_LIMIT = 2000;

/**
 * Stable signature for a runtime error (§3.1: "服务端对 message+source 规范化后的
 * 稳定哈希"). The client never sends this value — the server derives it from the
 * normalised message and source so a cosmetic change (whitespace, line numbers in
 * a URL, a ChunkLoadError counter) cannot bypass the resolve circuit breaker.
 */
export function computeErrorSignature(error: {
  message: string;
  source?: string;
  line?: number;
  column?: number;
}): string {
  const normalise = (value: string): string =>
    value
      .toLowerCase()
      .replace(/0x[0-9a-f]+/g, '0x')
      .replace(/\d+/g, '#')
      .replace(/\s+/g, ' ')
      .trim();

  const parts = [normalise(error.message)];
  if (error.source) parts.push(normalise(error.source.split('?')[0] ?? ''));
  if (error.line !== undefined) parts.push(`line:#`);

  let hash = 0x811c9dc5;
  const material = parts.join('|');
  for (let index = 0; index < material.length; index += 1) {
    hash ^= material.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
