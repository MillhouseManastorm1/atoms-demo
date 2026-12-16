import { describe, expect, it } from 'vitest';
import {
  chipsFor,
  compactChip,
  CREWBOARD_CHIPS,
  GENERIC_CHIPS,
  HOME_EXAMPLES,
  PRESET_PROMPTS,
} from '@/lib/presets';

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

/**
 * QA flagged that the same three Crewboard follow-ups were rendered on every
 * project, and that they wrapped to four lines in a 720p window. Both are rules
 * about this module, so both are pinned here.
 */
describe('chipsFor', () => {
  it('prefers the three suggestions the last version came with', () => {
    const result = chipsFor({
      seedKey: 'crewboard',
      suggestions: ['Add a streak counter', 'Add a settings drawer', 'Sort talks by date'],
    });
    expect(result.chips).toEqual(['Add a streak counter', 'Add a settings drawer', 'Sort talks by date']);
    expect(result.hint).toBeNull();
  });

  it('ignores a partial or unusable suggestion list', () => {
    expect(chipsFor({ seedKey: 'crewboard', suggestions: ['Only one'] }).chips).toEqual([
      ...CREWBOARD_CHIPS,
    ]);
    expect(chipsFor({ seedKey: 'crewboard', suggestions: ['', '  ', 'x'] }).chips).toEqual([
      ...CREWBOARD_CHIPS,
    ]);
  });

  it('shows the Crewboard follow-ups on the Crewboard project only', () => {
    expect(chipsFor({ seedKey: 'crewboard' }).chips).toEqual([...CREWBOARD_CHIPS]);
    expect(chipsFor({ seedKey: null }).chips).toEqual([...GENERIC_CHIPS]);
    expect(chipsFor({ seedKey: 'crash-lab' }).chips).toEqual([...GENERIC_CHIPS]);
  });

  it('points at the Issue Report instead of chips while Crash Lab has an open error', () => {
    const result = chipsFor({ seedKey: 'crash-lab', runtimeErrorActive: true });
    expect(result.chips).toEqual([]);
    expect(result.hint).toContain('Issue Report');
  });

  it('never returns a chip long enough to wrap the single-row strip', () => {
    const long =
      'Add keyboard shortcuts: N focuses the new-talk form, / focuses the filters, Esc resets them';
    const result = chipsFor({ seedKey: 'crewboard', suggestions: [long, long, long] });
    expect(result.chips).toHaveLength(3);
    for (const chip of result.chips) expect(chip.length).toBeLessThanOrEqual(41);
  });
});

describe('compactChip', () => {
  it('collapses whitespace and keeps short text untouched', () => {
    expect(compactChip('  Add   dark  mode ')).toBe('Add dark mode');
  });

  it('cuts on a word boundary and marks the cut', () => {
    const trimmed = compactChip('Add an export panel that lists every talk as JSON', 24);
    expect(trimmed.length).toBeLessThanOrEqual(25);
    expect(trimmed.endsWith('…')).toBe(true);
    expect(trimmed).not.toContain('  ');
  });

  it('does not leave an empty chip for whitespace-only input', () => {
    expect(compactChip('   ')).toBe('');
  });
});

describe('HOME_EXAMPLES', () => {
  it('offers three from-scratch ideas, distinct from the follow-up chips', () => {
    expect(HOME_EXAMPLES).toHaveLength(3);
    expect(new Set(HOME_EXAMPLES).size).toBe(3);
    for (const example of HOME_EXAMPLES) {
      expect(CREWBOARD_CHIPS).not.toContain(example);
      expect(example.length).toBeLessThanOrEqual(40);
    }
  });
});
