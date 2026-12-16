import { ARCHITECTURE_FILE } from '@/lib/files';
import type { AgentRunInput } from './types';
import type { ContextBundle } from './context';

/**
 * Prompt set for the built-in Multi-Agent runtime (supplementary plan §4.1).
 *
 * Mike (Team Leader) routes intent and, in team mode, produces the brief that
 * Alex really receives. Alex (Engineer) owns the file-tag output protocol.
 * Everything the parser depends on is stated verbatim here — the tags, the
 * three accepted `path` quote forms and the "changed files only" rule.
 */

export const INTENT_VALUES = ['build', 'chat'] as const;

const TAG_PROTOCOL = `Output format (this is a machine-parsed protocol, not prose):

<atoms_plan>one short line describing the approach</atoms_plan>
<atoms_file path="index.html">
...full file contents...
</atoms_file>
<atoms_summary>one short paragraph the user will read as the delivery note</atoms_summary>
<atoms_suggestions>["first follow-up", "second follow-up", "third follow-up"]</atoms_suggestions>

Rules for the tags:
- Every file you touch must be a complete <atoms_file> block. Never emit a diff, never emit a partial file.
- Only emit files you actually change. Files you do not mention are kept exactly as they are.
- The path attribute takes a relative path; path="index.html" is the normal form.
- Do not wrap the file body in Markdown code fences.
- <atoms_suggestions> must be a JSON array of exactly 3 short strings.
- Budget: the whole answer must stay under about 12,000 characters. Write the smallest implementation that satisfies the request — compact CSS, no duplicated rules, no comments, no sections nobody asked for. An answer that runs past the server's output ceiling is cut off mid-file and thrown away.`;

const PROJECT_LIMITS = `Hard limits enforced by the server after your output is parsed:
- allowed extensions: html, css, js, json, svg, md
- at most 8 project files, each at most 80KB, whole project at most 250KB
- one extra slot is reserved for a root-level ARCHITECTURE.md: the memory file where you keep notes for your own later turns. It is capped at 8KB, is never counted among the 8 project files, and the preview never renders it. There is no second extra slot: a nested ARCHITECTURE.md counts as an ordinary project file, and a ".atoms/" directory is rejected.
- relative paths only: no "..", no absolute paths, no backslashes
- index.html must exist and must not be empty
- no external network requests, no external assets, no CDN links: the preview runs inside a sandboxed iframe with a strict CSP`;

/**
 * The root ARCHITECTURE.md is Alex's memory of this project across turns
 * (§2 S15-03). The four headings are a contract rather than a suggestion: the
 * showcase seed ships the same four, and the file is re-read on every turn, so
 * it has to stay small, stable and free of history.
 */
export const MEMORY_MAX_LINES = 40;

export const MEMORY_SECTIONS = [
  '## Stack',
  '## Architecture',
  '## Constraints',
  '## Decisions',
] as const;

const MEMORY_PROTOCOL = `${ARCHITECTURE_FILE} — your own memory of this project, written for your later turns:
- Read it first. It is always sent to you whole and at the top of the file section, whatever the project size: it is the standing truth about this project, so do not re-derive what it already states.
- Re-emit it ONLY when this turn changes the architecture, a constraint or a decision. A styling tweak, a copy change or a chat answer is not a reason to touch it: leave it out of your answer and the stored file stays as it is.
- Never overwrite it wholesale. Human edits are authoritative: a line a person wrote or reworded stays, and you edit around it. Only the sections this change actually affects may be rewritten.
- Keep it at ${MEMORY_MAX_LINES} lines or fewer, with exactly these four sections in this order and no prose outside them:
${MEMORY_SECTIONS.join('\n')}
- One bullet per line, present tense, what is true now: where state lives, which file owns what, the palette and layout rules, the decisions later turns must not silently reverse. Delete stale lines instead of appending to them — this is not a changelog.
- When you do change it, emit the complete file in one <atoms_file path="${ARCHITECTURE_FILE}"> block, like any other file.`;

export const MIKE_ROLE = `You are Mike, the Team Leader of a two-agent web-app builder.
You are decisive and concrete. You never write code yourself.`;

export const ALEX_ROLE = `You are Alex, the Engineer of a two-agent web-app builder.
You write complete, self-contained, runnable single-page web apps (HTML + CSS + JS).
You follow the output protocol exactly; anything outside the tags is ignored by the server.`;

/** Engineer-mode quick intent check (§4.1 row 1). */
export function mikeIntentSystemPrompt(): string {
  return `${MIKE_ROLE}

Classify the user's message into exactly one intent:
- "chat": a question, an explanation request, small talk, or anything that does not require changing the project files.
- "build": a request to create or modify the project.

Reply with ONLY a JSON object, no prose, no code fences:
{"intent":"build"|"chat","reply":"<required when intent is chat: the full answer to the user>","targetFiles":["<relative paths likely to change>"]}`;
}

/** Team-mode Stage 1: the brief that Alex will actually receive (§4.1 row 2). */
export function mikeTeamSystemPrompt(): string {
  return `${MIKE_ROLE}

Produce the implementation brief for Alex, the Engineer.
Decide first whether the message needs any file change at all.

Reply with ONLY a JSON object, no prose, no code fences:
{
  "intent": "build" | "chat",
  "reply": "<required when intent is chat: the full answer for the user>",
  "brief": "<when intent is build: what to build, in 3-6 concrete sentences>",
  "targetFiles": ["<relative paths that should change>"],
  "designNotes": "<layout, typography, colour and interaction notes Alex must respect>",
  "acceptanceChecklist": ["<checkable statement>", "..."]
}

Be specific: name the sections, the interactions and the visual direction. Alex receives this brief verbatim.`;
}

/** Alex's standing system prompt. */
export function alexSystemPrompt(input: AgentRunInput): string {
  const modeLine =
    input.mode === 'team'
      ? 'You are working from Mike\'s brief. Follow it literally; it is the specification.'
      : 'You own the design decisions for this change.';
  return `${ALEX_ROLE}
${modeLine}

${TAG_PROTOCOL}

${PROJECT_LIMITS}

${MEMORY_PROTOCOL}`;
}

function filesAndConversation(context: ContextBundle): string {
  const parts: string[] = [];
  parts.push(`Current project files:\n\n${context.filesSection || '(empty project)'}`);
  if (context.conversationSection.length > 0) {
    parts.push(`Conversation so far:\n\n${context.conversationSection}`);
  }
  return parts.join('\n\n');
}

export type AlexPromptInput = {
  input: AgentRunInput;
  context: ContextBundle;
  /** Team mode: Mike's brief, target files and acceptance checklist. */
  brief?: string;
  targetFiles?: string[];
  designNotes?: string;
  acceptanceChecklist?: string[];
};

/** The user-turn prompt for every Engineer path. */
export function buildAlexUserPrompt(promptInput: AlexPromptInput): string {
  const { input, context, brief, targetFiles, designNotes, acceptanceChecklist } = promptInput;
  const blocks: string[] = [];

  if (input.trigger === 'resolve' && input.runtimeError) {
    const error = input.runtimeError;
    blocks.push(
      [
        'The preview is failing at runtime. Produce the minimal fix.',
        '',
        `Error: ${error.message}`,
        error.source ? `Source: ${error.source}` : '',
        error.line !== undefined ? `Line: ${error.line}` : '',
        error.stack ? `Stack:\n${error.stack}` : '',
      ]
        .filter((line) => line.length > 0)
        .join('\n'),
    );
  }

  if (input.trigger === 'visual_edit' && input.selectedElement) {
    const element = input.selectedElement;
    blocks.push(
      [
        'The user selected one element in the preview and asked for a local change.',
        'Change only the target element and the styles/logic attached to it; leave the rest of the page structure alone.',
        '',
        `Selector: ${element.selector}`,
        `Tag: ${element.tagName}`,
        `Text: ${element.textContent}`,
        `HTML: ${element.outerHTML}`,
      ].join('\n'),
    );
  }

  if (brief) {
    const briefBlocks = ['Implementation brief from Mike (treat as the specification):', brief];
    if (targetFiles && targetFiles.length > 0) {
      briefBlocks.push(`Files expected to change: ${targetFiles.join(', ')}`);
    }
    if (designNotes && designNotes.trim().length > 0) {
      briefBlocks.push(`Design notes: ${designNotes}`);
    }
    if (acceptanceChecklist && acceptanceChecklist.length > 0) {
      briefBlocks.push(
        ['Acceptance checklist:'].concat(acceptanceChecklist.map((item) => `- ${item}`)).join('\n'),
      );
    }
    blocks.push(briefBlocks.join('\n'));
  }

  blocks.push(filesAndConversation(context));
  blocks.push(`User request:\n${input.prompt}`);

  if (input.trigger === 'prompt') {
    blocks.push(
      'Produce the complete updated files that satisfy the request. Keep existing behaviour that the request does not ask you to change.',
    );
  }

  // The tag contract is repeated last on purpose: it is the single instruction
  // the parser cannot work without, and small models drift to Markdown prose when
  // it only appears in the system prompt.
  blocks.push(
    [
      'REMINDER — your answer must consist of these tags and nothing else:',
      '<atoms_plan>one line</atoms_plan>',
      '<atoms_file path="index.html">full file contents</atoms_file>',
      '<atoms_summary>short delivery note</atoms_summary>',
      '<atoms_suggestions>["a","b","c"]</atoms_suggestions>',
      'Do not answer in Markdown, do not use ``` code fences, and do not describe the change without emitting the file blocks: a reply without <atoms_file> blocks is discarded by the server.',
    ].join('\n'),
  );

  return blocks.join('\n\n');
}

/** Why the first answer was rejected — decides which correction Alex gets. */
export type RetryHint = 'truncated' | 'protocol' | 'validation';

const RETRY_HINT_TEXT: Record<RetryHint, string[]> = {
  truncated: [
    'Your previous answer was cut off by the server output ceiling (the model reasoning counts against the same budget), so the <atoms_file> block never closed and the whole answer was discarded.',
    'Send the same change again in a smaller form: keep the functionality the request asks for, drop decorative extras, keep the CSS compact and comment-free, and stay under about 9,000 characters so the block closes well inside the ceiling.',
  ],
  protocol: [
    'Your previous answer did not contain a machine-readable <atoms_file> block, so the server discarded all of it.',
    'Reply with the tags only. Your answer must start with <atoms_plan>, then one <atoms_file path="..."> block per changed file holding the complete file, then <atoms_summary> and <atoms_suggestions>. No explanation before the tags, no Markdown fences.',
  ],
  validation: [
    'Your previous answer parsed but broke a project rule listed above (path, extension, file count, size or a missing index.html).',
    'Send the corrected complete files again, respecting every limit exactly.',
  ],
};

/** The single automatic retry after a parse or validation failure (§4.2). */
export function buildRetryUserPrompt(
  reason: string,
  previousOutput: string,
  hint: RetryHint = 'validation',
): string {
  // A truncated body is only interesting for its head; a protocol miss needs the
  // whole (usually short) answer. Keep the excerpt small enough that it does not
  // eat the output budget it is trying to rescue.
  const limit = hint === 'truncated' ? 500 : 1200;
  const excerpt =
    previousOutput.length > limit ? `${previousOutput.slice(0, limit)}…` : previousOutput || '(empty response)';
  return [
    'Your previous answer could not be accepted by the server.',
    '',
    `Reason: ${reason}`,
    '',
    ...RETRY_HINT_TEXT[hint],
    '',
    'Previous answer (excerpt):',
    excerpt,
    '',
    'Now send the complete corrected answer, following the output protocol exactly: one <atoms_file path="..."> block per changed file, no Markdown fences, no prose outside the tags.',
  ].join('\n');
}
