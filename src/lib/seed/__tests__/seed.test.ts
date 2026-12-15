import { describe, expect, it } from 'vitest';
import { validateProjectFiles } from '@/lib/files';
import { DEFAULT_SEED_KEY, SEED_PROJECTS, STARTER_FILES } from '@/lib/seed/fixtures';
import { CREWBOARD_SEED } from '@/lib/seed/crewboard';

/**
 * The seed is what a reviewer sees first, so it is gated like production data:
 * every snapshot must pass the same validator a manual save passes, the showcase
 * must keep its real provenance (version sources + recorded events), and the
 * default project must be the showcase rather than the deliberately broken one.
 */

describe('seed fixtures', () => {
  it('two seeds: the showcase plus the runtime-error fixture', () => {
    expect(SEED_PROJECTS).toHaveLength(2);
    expect(SEED_PROJECTS.map((seed) => seed.seedKey).sort()).toEqual(['crash-lab', 'crewboard']);
    expect(DEFAULT_SEED_KEY).toBe('crewboard');
  });

  it('every version of every seed passes the manual-save validator', () => {
    for (const seed of SEED_PROJECTS) {
      for (const version of seed.versions) {
        const check = validateProjectFiles(version.files);
        expect(check.ok, `${seed.seedKey} v${version.number}: ${check.ok ? '' : check.message}`).toBe(true);
      }
    }
  });

  it('the showcase carries its real provenance, not a hand-written version chain', () => {
    expect(CREWBOARD_SEED.seedKey).toBe('crewboard');
    expect(CREWBOARD_SEED.title.length).toBeGreaterThan(0);
    const versions = [...CREWBOARD_SEED.versions].sort((left, right) => left.number - right.number);
    expect(versions.map((version) => version.number)).toEqual([1, 2, 3]);
    // v1 is the scaffold; the two generated snapshots keep source 'ai'.
    expect(versions.map((version) => version.source)).toEqual(['seed', 'ai', 'ai']);
    // Each generated snapshot names the prompt that produced it.
    for (const version of versions.slice(1)) expect(version.prompt.length).toBeGreaterThan(20);
  });

  it('the showcase keeps the recorded step events the Activity Card renders', () => {
    const assistant = CREWBOARD_SEED.messages.filter((message) => message.role === 'assistant');
    expect(assistant.length).toBe(2);
    for (const message of assistant) {
      const types = message.events.map((event) => event.type);
      expect(types).toContain('plan');
      expect(types.filter((type) => type === 'file.end').length).toBeGreaterThanOrEqual(1);
      expect(types).toContain('version.created');
      // Stream internals are dropped during baking; nothing else may be.
      expect(types).not.toContain('file.delta');
      expect(types).not.toContain('heartbeat');
    }
  });

  it('replays each turn question-first', () => {
    const roles = CREWBOARD_SEED.messages.map((message) => message.role);
    expect(roles).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('the showcase is a real three-file app, not a skeleton', () => {
    const latest = [...CREWBOARD_SEED.versions].sort((left, right) => right.number - left.number)[0];
    expect(Object.keys(latest.files).sort()).toEqual(['app.js', 'index.html', 'styles.css']);
    const total = Object.values(latest.files).join('').length;
    expect(total).toBeGreaterThan(6000);
    expect(latest.files['index.html']).toContain('Crewboard');
    expect(latest.files['app.js']).toContain('addEventListener');
  });

  it('the starter project a new workspace creates is valid on its own', () => {
    const check = validateProjectFiles(STARTER_FILES);
    expect(check.ok).toBe(true);
  });

  it('the crash fixture really contains the throwing lookup', () => {
    const crash = SEED_PROJECTS.find((seed) => seed.seedKey === 'crash-lab');
    expect(crash).toBeDefined();
    const files = crash?.versions[0]?.files ?? {};
    expect(files['app.js']).toContain('#cart-toggle');
    expect(files['index.html']).not.toContain('id="cart-toggle"');
  });
});
