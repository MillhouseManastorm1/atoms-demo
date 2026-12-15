import { mockRunDurationMs } from '@/lib/env';
import type { AgentRunInput, AgentRunOutput, AgentRuntime, RuntimeStreamEvent } from './types';

/**
 * Deterministic runtime for `MOCK_LLM=1` / `AGENT_RUNTIME=mock`.
 *
 * It is not a stub in the sense that matters: the files it emits are real files,
 * they travel through the same parser-free-but-validated path (merge ->
 * `validateProjectFiles` -> `appendVersionInTx`), and it streams on a real timer
 * so a 15s heartbeat is observable without paying for tokens. Output depends only
 * on the input (same prompt, same project => same bytes), which is what makes it
 * usable in tests and in demo recordings.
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

    const indexHtml = input.currentFiles['index.html'] ?? '<!doctype html>\n<html>\n<body>\n</body>\n</html>\n';
    const nextFiles: Record<string, string> = { 'index.html': applyMockSection(indexHtml, input.prompt) };

    // A second real file change keeps the incremental-merge path honest for
    // prompts that ask for styling; harmless otherwise.
    if (/style|css|colour|color|theme|样式|配色/i.test(input.prompt) && input.currentFiles['styles.css']) {
      nextFiles['styles.css'] = `${input.currentFiles['styles.css']}\n.mock-run { border: 1px solid #E5E7EB; border-radius: 16px; padding: 16px; }\n`;
    }

    const planText = `Add a deterministic section for "${shortPrompt(input.prompt)}" to index.html.`;
    emit({ type: 'plan', agent: 'Mike', text: planText });

    if (input.mode === 'team') {
      emit({ type: 'agent.switch', agent: 'Alex', role: 'Engineer' });
    }

    const paths = Object.keys(nextFiles).sort();
    const chunkBudget = Math.max(1, Math.floor(totalMs / Math.max(1, paths.length)));
    const perChunkDelay = Math.max(0, Math.floor(chunkBudget / 40));

    for (const path of paths) {
      const content = nextFiles[path] as string;
      emit({ type: 'file.start', path });
      const chunks = chunkText(content, Math.max(1, Math.ceil(content.length / 40)));
      for (const chunk of chunks) {
        if (signal.aborted) throw new Error('ABORTED');
        await mockDelay(perChunkDelay, signal);
        emit({ type: 'file.delta', path, chunk });
      }
      emit({ type: 'file.end', path, bytes: new TextEncoder().encode(content).length });
    }

    const summary = `Added a deterministic section for "${shortPrompt(input.prompt)}" (MOCK_LLM=1).`;
    return {
      outcome: 'files_updated',
      agent: 'Alex',
      summary,
      versionLabel: `Mock run · ${shortPrompt(input.prompt)}`,
      suggestions: [
        'Add a dark mode toggle',
        'Make this section collapsible',
        'Show the raw JSON of this run',
      ],
      planText,
      changedFiles: nextFiles,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    };
  }
}
