import { describe, expect, it } from 'vitest';
import { ARCHITECTURE_FILE, MAX_ARCHITECTURE_BYTES, validateProjectFiles } from '@/lib/files';
import { MEMORY_MAX_LINES, MEMORY_SECTIONS } from '@/lib/runtime/prompts';
import { CREWBOARD_SEED } from '@/lib/seed/crewboard';
import { CREWBOARD_MEMORY, DEFAULT_SEED_KEY, SEED_PROJECTS } from '@/lib/seed/fixtures';

/**
 * S15-03: the showcase seed ships a real memory file, so a reviewer who opens the
 * default workspace sees the feature instead of an empty slot. It has to obey the
 * same contract the prompt states (four sections, 40 lines, 8KB) and it must not
 * be hand-edited into the generated snapshot module.
 */

function latestVersion(seed: (typeof SEED_PROJECTS)[number]) {
  return [...seed.versions].sort((left, right) => right.number - left.number)[0];
}

const showcase = SEED_PROJECTS.find((seed) => seed.seedKey === DEFAULT_SEED_KEY);

describe('showcase seed — ARCHITECTURE.md', () => {
  it('ships the memory file on the snapshot the workspace opens on', () => {
    expect(showcase).toBeDefined();
    const latest = latestVersion(showcase!);
    expect(latest).toBeDefined();
    expect(Object.keys(latest!.files).sort()).toEqual([
      ARCHITECTURE_FILE,
      'app.js',
      'index.html',
      'styles.css',
    ]);
    expect(latest!.files[ARCHITECTURE_FILE]).toBe(CREWBOARD_MEMORY);
    expect(latest!.summary.added).toContain(ARCHITECTURE_FILE);
  });

  it('passes the manual-save validator and the memory-file budgets', () => {
    const latest = latestVersion(showcase!);
    const check = validateProjectFiles(latest!.files);
    expect(check.ok, check.ok ? '' : check.message).toBe(true);

    expect(Buffer.byteLength(CREWBOARD_MEMORY, 'utf8')).toBeLessThanOrEqual(MAX_ARCHITECTURE_BYTES);
    expect(CREWBOARD_MEMORY.split('\n').length).toBeLessThanOrEqual(MEMORY_MAX_LINES);
  });

  it('uses exactly the four fixed sections, in order', () => {
    const headings = CREWBOARD_MEMORY.match(/^## .+$/gm) ?? [];
    expect(headings).toEqual([...MEMORY_SECTIONS]);
  });

  it('carries real notes about the showcase, not a placeholder', () => {
    expect(CREWBOARD_MEMORY).toContain('# Crewboard 2026');
    expect(CREWBOARD_MEMORY).toContain('crewboard.talks.v1');
    expect(CREWBOARD_MEMORY).toContain('render()');
    expect(CREWBOARD_MEMORY).toContain('#4F6BFF');
    // Every section has at least one line under it.
    for (const section of MEMORY_SECTIONS) {
      const at = CREWBOARD_MEMORY.indexOf(section);
      expect(at).toBeGreaterThan(-1);
      const body = CREWBOARD_MEMORY.slice(at + section.length).split(/\n## /)[0] ?? '';
      expect(body.trim().length, `${section} has no bullets`).toBeGreaterThan(0);
    }
  });

  it('keeps the memory file out of the earlier snapshots and out of crash-lab', () => {
    const versions = [...showcase!.versions].sort((left, right) => left.number - right.number);
    for (const version of versions.slice(0, -1)) {
      expect(Object.keys(version.files)).not.toContain(ARCHITECTURE_FILE);
    }
    const crash = SEED_PROJECTS.find((seed) => seed.seedKey === 'crash-lab');
    expect(crash).toBeDefined();
    for (const version of crash!.versions) {
      expect(Object.keys(version.files)).not.toContain(ARCHITECTURE_FILE);
    }
  });

  it('leaves the generated snapshot module untouched', () => {
    // The baked module is the pipeline's output; the memory file is attached in
    // fixtures.ts, so re-baking the seed can never clobber these notes.
    const generated = latestVersion(CREWBOARD_SEED);
    expect(Object.keys(generated!.files).sort()).toEqual(['app.js', 'index.html', 'styles.css']);
  });
});
