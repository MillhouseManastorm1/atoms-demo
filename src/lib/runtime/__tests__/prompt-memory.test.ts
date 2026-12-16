import { describe, expect, it } from 'vitest';
import { ARCHITECTURE_FILE } from '@/lib/files';
import {
  alexSystemPrompt,
  buildAlexUserPrompt,
  MEMORY_MAX_LINES,
  MEMORY_SECTIONS,
} from '@/lib/runtime/prompts';
import { buildContext } from '@/lib/runtime/context';
import type { AgentRunInput } from '@/lib/runtime/types';

/**
 * S15-03 frozen contract for the memory file, as the model is told it:
 * update only when architecture / constraints / decisions change, at most 40
 * lines in four fixed sections, and never overwrite human edits. The assertions
 * below are worded after the contract, so a softened instruction fails the test
 * instead of quietly changing behaviour.
 */

const baseInput = {
  runId: 'r1',
  requestId: 'q1',
  workspaceId: 'w1',
  projectId: 'p1',
  trigger: 'prompt',
  prompt: 'Change the accent colour on the speaker line.',
  currentFiles: { 'index.html': '<!doctype html><html><body></body></html>' },
  recentMessages: [],
  versionHistory: [],
  mode: 'team',
} as unknown as AgentRunInput;

describe('Alex system prompt — memory file protocol', () => {
  for (const mode of ['team', 'engineer'] as const) {
    it(`states how and when to maintain ${ARCHITECTURE_FILE} in ${mode} mode`, () => {
      const system = alexSystemPrompt({ ...baseInput, mode });

      // It is the memory file, described as the model's own notes.
      expect(system).toContain(ARCHITECTURE_FILE);
      expect(system).toContain('your own memory of this project');

      // Pinned / whole: the model is told the file always arrives complete on top.
      expect(system).toContain('always sent to you whole and at the top of the file section');

      // Triggers: only a change of architecture, constraint or decision.
      expect(system).toContain('Re-emit it ONLY when this turn changes the architecture, a constraint or a decision');

      // Never an unconditional overwrite; human edits win.
      expect(system).toContain('Never overwrite it wholesale');
      expect(system).toContain('Human edits are authoritative');

      // Size and shape: 40 lines, four fixed sections, in order, nothing else.
      expect(system).toContain(`${MEMORY_MAX_LINES} lines or fewer`);
      expect(system).toContain('exactly these four sections in this order');
      let cursor = -1;
      for (const section of MEMORY_SECTIONS) {
        const at = system.indexOf(section);
        expect(at, `section ${section} missing from the system prompt`).toBeGreaterThan(-1);
        expect(at, `section ${section} is out of order`).toBeGreaterThan(cursor);
        cursor = at;
      }
    });
  }

  it('keeps the four sections and the line budget at the contract values', () => {
    expect(MEMORY_MAX_LINES).toBe(40);
    expect(MEMORY_SECTIONS).toHaveLength(4);
    expect([...MEMORY_SECTIONS]).toEqual(['## Stack', '## Architecture', '## Constraints', '## Decisions']);
  });

  it('does not change the user turn: the tag reminder still closes the prompt', () => {
    const input = { ...baseInput, mode: 'engineer' } as AgentRunInput;
    const context = buildContext({ files: input.currentFiles, messages: [], versions: [] });
    const user = buildAlexUserPrompt({ input, context });
    expect(user.slice(user.lastIndexOf('REMINDER'))).toContain('discarded by the server');
    // The maintenance rules live in the standing system prompt, not per turn.
    expect(user).not.toContain('Re-emit it ONLY when this turn changes');
  });

  it('opens the user turn file section with the memory file', () => {
    const input = {
      ...baseInput,
      mode: 'engineer',
      currentFiles: {
        'index.html': '<!doctype html><html><body></body></html>',
        [ARCHITECTURE_FILE]: '# Notes\n\n## Stack\n- three files\n',
      },
    } as AgentRunInput;
    const context = buildContext({ files: input.currentFiles, messages: [], versions: [] });
    const user = buildAlexUserPrompt({ input, context });
    expect(user).toContain(`Current project files:\n\n--- ${ARCHITECTURE_FILE} ---`);
  });
});
