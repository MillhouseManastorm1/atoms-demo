import { AppError } from '@/lib/errors';
import { mockRunDurationMs } from '@/lib/env';
import type {
  AgentRunInput,
  AgentRunOutput,
  AgentRuntime,
  ResolveErrorPayload,
  RuntimeStreamEvent,
} from './types';

/**
 * Deterministic runtime for `MOCK_LLM=1` / `AGENT_RUNTIME=mock`.
 *
 * It is not a stub in the sense that matters: the files it emits are real files,
 * they travel through the same parser-free-but-validated path (merge ->
 * `validateProjectFiles` -> `appendVersionInTx`), and it streams on a real timer
 * so a 15s heartbeat is observable without paying for tokens. Output depends only
 * on the input (same prompt, same project => same bytes), which is what makes it
 * usable in tests and in demo recordings.
 *
 * M3 adds two behaviours, both scoped to `trigger === 'resolve'`:
 *
 *  1. `applyMinimalRepair()` — a real, deterministic code transform. When the
 *     runtime error came from dereferencing a `document.querySelector` result
 *     that came back null (the Crash Lab fixture), the repair inserts an
 *     early-return guard under that lookup. The preview genuinely stops throwing
 *     afterwards; neither the failure nor the fix is pre-scripted.
 *  2. `MOCK_FORCE_FAILURE:<n,m,...>` — a documented test-double switch: when the
 *     injected error message carries that marker, the listed resolve attempts for
 *     that signature throw `UPSTREAM_FAILED`, so the §7.2-6 signature circuit can
 *     be exercised end to end (two real failures -> 409, success -> cleared)
 *     without touching any production code path.
 */

const CHAT_PATTERN =
  /^\s*(what|why|how|explain|which|who|when|where|is|are|does|do|can|could|tell me|describe|这个|什么|为什么|怎么|如何|可以说说|介绍一下)/i;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Small stable hash so the same prompt always yields the same marker. */
function stableHash(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function shortPrompt(prompt: string): string {
  const singleLine = prompt.replace(/\s+/g, ' ').trim();
  return singleLine.length > 48 ? `${singleLine.slice(0, 47)}…` : singleLine;
}

function chunkText(text: string, size: number): string[] {
  const chunks: string[] = [];
  for (let index = 0; index < text.length; index += size) chunks.push(text.slice(index, index + size));
  return chunks.length > 0 ? chunks : [''];
}

/** Timer that resolves early (never throws) when the run is aborted. */
function mockDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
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

/** Inserts the deterministic section just before `</body>` when possible. */
export function applyMockSection(indexHtml: string, prompt: string): string {
  const marker = stableHash(prompt);
  const heading = escapeHtml(shortPrompt(prompt));
  const section = [
    `  <section class="mock-run" data-mock="${marker}">`,
    `    <h2>${heading}</h2>`,
    '    <p>Deterministic MOCK_LLM=1 render. This file was produced by the mock runtime and committed through the real validate + atomic-version path.</p>',
    '  </section>',
    '',
  ].join('\n');

  const closingIndex = indexHtml.lastIndexOf('</body>');
  if (closingIndex < 0) return `${indexHtml}\n${section}`;
  return `${indexHtml.slice(0, closingIndex)}${section}${indexHtml.slice(closingIndex)}`;
}

export const MOCK_FAILURE_MARKER = 'MOCK_FORCE_FAILURE:';

const REPAIR_HEADER = '// MOCK_LLM=1 resolve pass';

/* -------------------------------------------------------------------------- */
/* Deterministic failure plan (§7.2-6 wiring evidence)                         */
/* -------------------------------------------------------------------------- */

/** signature -> resolve attempts already served by the mock. */
const resolveAttempts = new Map<string, number>();

/**
 * `MOCK_FORCE_FAILURE:1,3` -> `[1, 3]`. Returns null when the message carries no
 * marker, which is the normal (honest) case for every real runtime error.
 */
export function parseFailurePlan(message: string): number[] | null {
  const index = message.indexOf(MOCK_FAILURE_MARKER);
  if (index < 0) return null;
  const tail = message.slice(index + MOCK_FAILURE_MARKER.length);
  const match = /^\s*(\d+(?:\s*,\s*\d+)*)/.exec(tail);
  if (!match) return null;
  const attempts = match[1]
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isInteger(value) && value > 0);
  return attempts.length > 0 ? [...new Set(attempts)].sort((left, right) => left - right) : null;
}

/** Test hook: forget every recorded attempt (never called from request handling). */
export function resetMockResolveAttempts(): void {
  resolveAttempts.clear();
}

/* -------------------------------------------------------------------------- */
/* Minimal repair                                                             */
/* -------------------------------------------------------------------------- */

const DECL_RE =
  /^(\s*)(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*document\.querySelector(?:All)?\s*\(/;

export type RepairResult = {
  content: string;
  /** True when this pass inserted the early-return guard. */
  guardInserted: boolean;
  /** True when the guard was already in place (a no-op repair still yields a real version). */
  alreadyGuarded: boolean;
  guardedName: string | null;
};

/**
 * The smallest change that removes a null dereference: an early return straight
 * after the lookup that produced the null. Deterministic and idempotent — a file
 * that already carries the guard keeps it, and the pass comment still makes the
 * write a real change, so a second resolve on the same file is a real version
 * instead of a validation rejection.
 */
export function applyMinimalRepair(content: string, pass: number): RepairResult {
  const lines = content.split('\n');
  let guardInserted = false;
  let alreadyGuarded = false;
  let guardedName: string | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const declaration = DECL_RE.exec(lines[index] as string);
    if (!declaration) continue;
    const indent = declaration[1] ?? '';
    const name = declaration[2];
    if (!name) continue;

    const useIndex = lines.findIndex(
      (line, position) => position > index && new RegExp(`\\b${name}\\.[A-Za-z_]`).test(line),
    );
    if (useIndex < 0) continue;

    guardedName = name;
    const next = lines[index + 1] ?? '';
    if (next.includes(`if (!${name}) return;`)) {
      alreadyGuarded = true;
      break;
    }

    lines.splice(
      index + 1,
      0,
      `${indent}if (!${name}) return; // missing element: guarded by the Resolve run`,
    );
    guardInserted = true;
    break;
  }

  const rebuilt = lines.join('\n');
  const header = `${REPAIR_HEADER} ${pass} — deterministic repair, committed through the real version path.`;
  // Refresh the pass marker instead of keeping the first one: a second resolve on
  // an already-guarded file must still produce different bytes, otherwise the
  // merged snapshot is "no changes" and validation rejects a legitimate repair.
  let withHeader: string;
  if (rebuilt.startsWith(REPAIR_HEADER)) {
    const newline = rebuilt.indexOf('\n');
    withHeader = newline < 0 ? header : `${header}${rebuilt.slice(newline)}`;
  } else {
    withHeader = `${header}\n${rebuilt}`;
  }

  return { content: withHeader, guardInserted, alreadyGuarded, guardedName };
}

/** The file the error came from, else the only script the fixture ships. */
function pickRepairTarget(files: Record<string, string>, source: string | undefined): string | null {
  const base = (source ?? '').split(/[?#]/)[0]?.split('/').pop() ?? '';
  if (base.length > 0 && files[base] !== undefined) return base;
  if (files['app.js'] !== undefined) return 'app.js';
  return null;
}

type Plan = {
  agentSwitch: 'Mike' | 'Alex';
  planText: string;
  nextFiles: Record<string, string>;
  summary: string;
  versionLabel: string;
  suggestions: string[];
};

export class MockRuntime implements AgentRuntime {
  readonly name = 'mock' as const;

  async run(
    input: AgentRunInput,
    emit: (event: RuntimeStreamEvent) => void,
    signal: AbortSignal,
  ): Promise<AgentRunOutput> {
    const totalMs = mockRunDurationMs();
    const wantsChat = input.trigger === 'prompt' && CHAT_PATTERN.test(input.prompt);

    emit({ type: 'agent.switch', agent: 'Mike', role: 'Team Leader' });

    if (wantsChat) {
      const reply = [
        'MOCK_LLM=1 is answering deterministically, without touching the project.',
        '',
        `You asked: "${input.prompt.trim()}"`,
        '',
        `This project currently holds ${Object.keys(input.currentFiles).length} file(s): ${Object.keys(
          input.currentFiles,
        ).join(', ') || '(none)'}.`,
        'Set MOCK_LLM=0 (and AGENT_RUNTIME=direct) to route the same question to the real model.',
      ].join('\n');
      emit({ type: 'assistant.message', agent: 'Mike', text: reply, halt: true });
      await mockDelay(Math.min(600, totalMs), signal);
      return {
        outcome: 'chat_only',
        agent: 'Mike',
        reply,
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      };
    }

    const plan =
      input.trigger === 'resolve'
        ? await this.buildResolvePlan(input, emit, totalMs, signal)
        : this.buildBuildPlan(input);

    if (plan.agentSwitch === 'Alex') {
      emit({ type: 'agent.switch', agent: 'Alex', role: 'Engineer' });
    }
    emit({ type: 'plan', agent: plan.agentSwitch, text: plan.planText });

    const paths = Object.keys(plan.nextFiles).sort();
    const chunkBudget = Math.max(1, Math.floor(totalMs / Math.max(1, paths.length)));
    const perChunkDelay = Math.max(0, Math.floor(chunkBudget / 40));

    for (const path of paths) {
      const content = plan.nextFiles[path] as string;
      emit({ type: 'file.start', path });
      const chunks = chunkText(content, Math.max(1, Math.ceil(content.length / 40)));
      for (const chunk of chunks) {
        if (signal.aborted) throw new Error('ABORTED');
        await mockDelay(perChunkDelay, signal);
        emit({ type: 'file.delta', path, chunk });
      }
      emit({ type: 'file.end', path, bytes: new TextEncoder().encode(content).length });
    }

    return {
      outcome: 'files_updated',
      agent: 'Alex',
      summary: plan.summary,
      versionLabel: plan.versionLabel,
      suggestions: plan.suggestions,
      planText: plan.planText,
      changedFiles: plan.nextFiles,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    };
  }

  private buildBuildPlan(input: AgentRunInput): Plan {
    const indexHtml =
      input.currentFiles['index.html'] ?? '<!doctype html>\n<html>\n<body>\n</body>\n</html>\n';
    const nextFiles: Record<string, string> = {
      'index.html': applyMockSection(indexHtml, input.prompt),
    };

    // A second real file change keeps the incremental-merge path honest for
    // prompts that ask for styling; harmless otherwise.
    if (
      /style|css|colour|color|theme|样式|配色/i.test(input.prompt) &&
      input.currentFiles['styles.css']
    ) {
      nextFiles['styles.css'] = `${input.currentFiles['styles.css']}\n.mock-run { border: 1px solid #E5E7EB; border-radius: 16px; padding: 16px; }\n`;
    }

    return {
      agentSwitch: input.mode === 'team' ? 'Alex' : 'Mike',
      planText: `Add a deterministic section for "${shortPrompt(input.prompt)}" to index.html.`,
      nextFiles,
      summary: `Added a deterministic section for "${shortPrompt(input.prompt)}" (MOCK_LLM=1).`,
      versionLabel: `Mock run · ${shortPrompt(input.prompt)}`,
      suggestions: [
        'Add a dark mode toggle',
        'Make this section collapsible',
        'Show the raw JSON of this run',
      ],
    };
  }

  private async buildResolvePlan(
    input: AgentRunInput,
    emit: (event: RuntimeStreamEvent) => void,
    totalMs: number,
    signal: AbortSignal,
  ): Promise<Plan> {
    const error: ResolveErrorPayload | undefined = input.runtimeError;
    if (!error) {
      throw new AppError('BAD_REQUEST', 'A resolve run needs the runtime error it is fixing.');
    }

    const signature = error.signature || stableHash(`${error.message}|${error.source ?? ''}`);
    const attempt = (resolveAttempts.get(signature) ?? 0) + 1;
    resolveAttempts.set(signature, attempt);

    const failurePlan = parseFailurePlan(error.message);
    if (failurePlan && failurePlan.includes(attempt)) {
      emit({
        type: 'retry',
        reason: `mock-forced-failure attempt ${attempt} of plan [${failurePlan.join(', ')}] for signature ${signature}`,
        attempt,
      });
      await mockDelay(Math.min(400, totalMs), signal);
      throw new AppError(
        'UPSTREAM_FAILED',
        `MOCK_LLM=1 forced a resolve failure on attempt ${attempt} (plan ${failurePlan.join(
          ',',
        )}). Deterministic test-double path used to exercise the signature circuit.`,
      );
    }

    const target = pickRepairTarget(input.currentFiles, error.source);
    const source = target ? input.currentFiles[target] : undefined;
    if (!target || source === undefined) {
      throw new AppError(
        'UPSTREAM_FAILED',
        `MOCK_LLM=1 could not locate the file behind "${shortPrompt(error.message)}".`,
      );
    }

    const repair = applyMinimalRepair(source, attempt);
    if (!repair.guardInserted && !repair.alreadyGuarded) {
      throw new AppError(
        'UPSTREAM_FAILED',
        `MOCK_LLM=1 found no element lookup to guard for "${shortPrompt(error.message)}".`,
      );
    }

    const summary = repair.guardInserted
      ? `Added a null guard for \`${repair.guardedName}\` in ${target}. The lookup on the missing element can no longer be dereferenced, so the preview stops throwing.`
      : `Kept the existing null guard for \`${repair.guardedName}\` in ${target}; the preview already stopped throwing.`;

    return {
      agentSwitch: 'Alex',
      planText: `Repair ${target}: insert an early return after the element lookup that returned null, so the reported "${shortPrompt(error.message)}" cannot happen again.`,
      nextFiles: { [target]: repair.content },
      summary,
      versionLabel: `Resolve · ${shortPrompt(error.message)}`,
      suggestions: [
        'Add the missing element to index.html',
        'Show the diff of this fix',
        'Add a regression test for this panel',
      ],
    };
  }
}
