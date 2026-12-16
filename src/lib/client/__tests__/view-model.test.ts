import { describe, expect, it } from 'vitest';
import {
  agentDisplay,
  latestAgent,
  latestSuggestions,
  suggestionsFromEvents,
  titleFromPrompt,
} from '@/lib/client/view-model';
import type { ChatMessage, RunEvent } from '@/lib/types';

/** The rules QA flagged as "details", pinned so they cannot drift back. */
describe('titleFromPrompt', () => {
  it('names a project after the first sentence of the prompt', () => {
    expect(titleFromPrompt('Minimal Pomodoro timer with laps. Use a monospace face.')).toBe(
      'Minimal Pomodoro timer with laps',
    );
  });

  it('cuts a long prompt to a readable length on a word boundary', () => {
    const title = titleFromPrompt(
      'Build an interactive tip calculator that splits the bill between any number of people',
    );
    expect(title.length).toBeLessThanOrEqual(33);
    expect(title.endsWith('…')).toBe(true);
    expect(title).not.toContain('  ');
  });

  it('falls back instead of producing an empty title', () => {
    expect(titleFromPrompt('   ')).toBe('Untitled project');
    expect(titleFromPrompt('...')).toBe('Untitled project');
  });

  it('collapses newlines so a multi-line prompt still yields one title', () => {
    expect(titleFromPrompt('Daily habit tracker\nwith streaks')).toBe(
      'Daily habit tracker with streaks',
    );
  });
});

describe('agentDisplay', () => {
  it('labels Mike as the Team Leader and Alex as the Engineer', () => {
    expect(agentDisplay('Mike')).toEqual({ name: 'Mike', role: 'Team Leader' });
    expect(agentDisplay('Alex')).toEqual({ name: 'Alex', role: 'Engineer' });
  });

  it('keeps an unknown agent honest instead of inventing a role', () => {
    expect(agentDisplay('Watson')).toEqual({ name: 'Watson', role: 'Agent' });
    expect(agentDisplay(null)).toEqual({ name: 'Alex', role: 'Engineer' });
  });

  it('follows the latest agent.switch of a live run', () => {
    const events: RunEvent[] = [
      { type: 'run.started' },
      { type: 'agent.switch', agent: 'Mike', role: 'Team Leader' },
      { type: 'file.start', path: 'index.html' },
      { type: 'agent.switch', agent: 'Alex', role: 'Engineer' },
    ];
    expect(latestAgent(events)).toEqual({ name: 'Alex', role: 'Engineer' });
  });

  it('defaults to Alex when no switch arrived yet', () => {
    expect(latestAgent([{ type: 'run.started' }])).toEqual({ name: 'Alex', role: 'Engineer' });
  });
});

function assistantMessage(id: string, events: RunEvent[]): ChatMessage {
  return {
    id,
    role: 'assistant',
    agent: 'Alex',
    content: 'done',
    events,
    versionId: null,
    createdAt: new Date(0).toISOString(),
  };
}

describe('latestSuggestions', () => {
  it('reads the three suggestions of the newest committed version', () => {
    const messages = [
      assistantMessage('m1', [
        { type: 'version.created', number: 2, suggestions: ['Old one', 'Old two', 'Old three'] },
      ]),
      assistantMessage('m2', [
        { type: 'version.created', number: 3, suggestions: ['Add a timer', 'Add rounds', 'Add sound'] },
      ]),
    ];
    expect(latestSuggestions(messages)).toEqual(['Add a timer', 'Add rounds', 'Add sound']);
  });

  it('ignores user, system and suggestion-less messages', () => {
    const messages: ChatMessage[] = [
      {
        id: 'u1',
        role: 'user',
        agent: null,
        content: 'hi',
        events: [],
        versionId: null,
        createdAt: new Date(0).toISOString(),
      },
      assistantMessage('a1', [{ type: 'version.created', number: 1 }]),
    ];
    expect(latestSuggestions(messages)).toEqual([]);
  });

  it('compacts long suggestions to chip length', () => {
    const messages = [
      assistantMessage('m1', [
        {
          type: 'version.created',
          number: 2,
          suggestions: [
            'Add a keyboard shortcut that focuses the talk form immediately',
            'Add an export panel',
            'Add a filter bar',
          ],
        },
      ]),
    ];
    const chips = latestSuggestions(messages);
    expect(chips).toHaveLength(3);
    for (const chip of chips) expect(chip.length).toBeLessThanOrEqual(41);
  });
});

describe('suggestionsFromEvents', () => {
  it('reads the same shape from a live run', () => {
    const events: RunEvent[] = [
      { type: 'file.end', path: 'index.html' },
      { type: 'version.created', number: 4, suggestions: ['A', 'B', 'C'] },
    ];
    expect(suggestionsFromEvents(events)).toEqual(['A', 'B', 'C']);
  });

  it('returns nothing when the event carried no usable list', () => {
    expect(suggestionsFromEvents([{ type: 'run.started' }])).toEqual([]);
  });
});
