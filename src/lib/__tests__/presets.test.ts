import { describe, expect, it } from 'vitest';
import { PRESET_PROMPTS } from '@/lib/presets';

/**
 * The preset prompts are shown as chips in two places and were each measured
 * against the live pipeline, so the list itself is a contract: exactly three,
 * distinct, short enough to render as a pill, and phrased as an instruction.
 */
describe('PRESET_PROMPTS', () => {
  it('holds exactly three prompts', () => {
    expect(PRESET_PROMPTS).toHaveLength(3);
  });

  it('has no duplicates and no empty entry', () => {
    const trimmed = PRESET_PROMPTS.map((prompt) => prompt.trim());
    expect(new Set(trimmed).size).toBe(3);
    for (const prompt of trimmed) expect(prompt.length).toBeGreaterThan(10);
  });

  it('keeps every prompt short enough to render as a chip', () => {
    for (const prompt of PRESET_PROMPTS) expect(prompt.length).toBeLessThanOrEqual(140);
  });

  it('never references anything the sandboxed preview cannot do', () => {
    const forbidden = ['clipboard', 'download', 'fetch(', 'localStorage'];
    for (const prompt of PRESET_PROMPTS) {
      for (const token of forbidden) {
        expect(prompt.toLowerCase()).not.toContain(token);
      }
    }
  });
});
