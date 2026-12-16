import { compactChip } from '@/lib/presets';
import type { ChatMessage, RunEvent } from '@/lib/types';

/**
 * Pure view-model helpers for the workspace shell.
 *
 * They live outside the React components so the state rules QA flagged (titles for
 * new projects, Mike/Alex role labels, which suggestions belong to the open
 * project) can be unit-tested without a DOM.
 */

/**
 * A readable project title from the prompt the user just typed.
 *
 * The Home composer used to create every project as "Untitled project", which is
 * how the project dropdown ended up full of identical rows.
 */
export function titleFromPrompt(prompt: string, limit = 32): string {
  const collapsed = prompt.replace(/\s+/g, ' ').trim();
  if (collapsed.length === 0) return 'Untitled project';

  // First sentence, without its terminator.
  const sentence = collapsed.split(/(?<=[.!?])\s/)[0] ?? collapsed;
  const cleaned = sentence.replace(/[.!?]+$/, '').trim();
  if (cleaned.length === 0) return 'Untitled project';
  if (cleaned.length <= limit) return cleaned.slice(0, 120);

  const cut = cleaned.slice(0, limit);
  const lastSpace = cut.lastIndexOf(' ');
  const head = lastSpace >= Math.floor(limit / 2) ? cut.slice(0, lastSpace) : cut;
  return `${head.trimEnd()}…`.slice(0, 120);
}

/** The two roles the pipeline really has (`agent.switch` carries both). */
const AGENT_ROLES: Record<string, string> = {
  mike: 'Team Leader',
  alex: 'Engineer',
};

export type AgentLabel = { name: string; role: string };

/**
 * `Mike` is the Team Leader and `Alex` is the Engineer. The chat used to stamp
 * every message with "· Engineer", including Mike's.
 */
export function agentDisplay(agent: string | null | undefined): AgentLabel {
  const name = (agent ?? '').trim() || 'Alex';
  const role = AGENT_ROLES[name.toLowerCase()] ?? 'Agent';
  return { name, role };
}

/** The agent of the most recent `agent.switch`, so a live card can follow it. */
export function latestAgent(events: readonly RunEvent[]): AgentLabel {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.type === 'agent.switch' && typeof event.agent === 'string') {
      return agentDisplay(event.agent);
    }
  }
  return agentDisplay('Alex');
}

/**
 * The three follow-ups that came with the newest committed version.
 *
 * Reads `version.created.suggestions` out of the persisted message events; returns
 * an empty list when the model did not produce exactly three usable entries, so the
 * caller falls back to the per-project defaults.
 */
export function latestSuggestions(messages: readonly ChatMessage[], limit = 40): string[] {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== 'assistant') continue;
    for (let inner = message.events.length - 1; inner >= 0; inner -= 1) {
      const raw = message.events[inner].suggestions;
      if (!Array.isArray(raw)) continue;
      const chips = raw
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => compactChip(entry, limit))
        .filter((entry) => entry.length > 0)
        .slice(0, 3);
      if (chips.length === 3) return chips;
    }
  }
  return [];
}

/** Same three suggestions, read from the live event stream of a run in progress. */
export function suggestionsFromEvents(events: readonly RunEvent[], limit = 40): string[] {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const raw = events[index].suggestions;
    if (!Array.isArray(raw)) continue;
    const chips = raw
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => compactChip(entry, limit))
      .filter((entry) => entry.length > 0)
      .slice(0, 3);
    if (chips.length === 3) return chips;
  }
  return [];
}
