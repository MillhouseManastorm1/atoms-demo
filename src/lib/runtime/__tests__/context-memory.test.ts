import { describe, expect, it } from 'vitest';
import { ARCHITECTURE_FILE, MAX_ARCHITECTURE_BYTES } from '@/lib/files';
import { buildContext, VFS_FULL_TEXT_BUDGET } from '@/lib/runtime/context';

/**
 * S15-03 DoD: the root ARCHITECTURE.md is Alex's memory of the project, so the
 * file section must carry it **complete and first** in `full` and in `compressed`
 * mode. The failure this pins down is the quiet one: past 40KB the file degrades
 * to a one-line summary, i.e. the headings survive and every real constraint
 * (palette, state owner, the decision not to add a fifth filter) disappears.
 *
 * The bulky fixtures below are inert filler on purpose — what is asserted is the
 * memory block, not the noisy project files around it.
 */

const MEMORY = `# Architecture notes

## Stack
- MEMORY_MARKER_STACK: three files, no frameworks.

## Architecture
- MEMORY_MARKER_ARCH: app.js owns the talks array.

## Constraints
- MEMORY_MARKER_CONSTRAINT: the palette is fixed.

## Decisions
- MEMORY_MARKER_DECISION: Confirmed means Rehearsed.
`;

/** A memory file close to the 8KB cap, so "complete" is not a small-string artefact. */
function bigMemory(): string {
  const pad = (tag: string, size: number) => `- ${tag}: ${'n'.repeat(size)}\n`;
  const body =
    '# Architecture notes\n\n## Stack\n' +
    pad('MEMORY_HEAD_STACK', 1200) +
    '\n## Architecture\n' +
    pad('MEMORY_HEAD_ARCH', 1200) +
    '\n## Constraints\n' +
    pad('MEMORY_HEAD_CONSTRAINT', 1200) +
    '\n## Decisions\n' +
    pad('MEMORY_TAIL_DECISION', 1200);
  expect(new TextEncoder().encode(body).length).toBeGreaterThan(4000);
  expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(MAX_ARCHITECTURE_BYTES);
  return body;
}

const SMALL_FILES: Record<string, string> = {
  'index.html': '<!doctype html>\n<html><body><main id="app"></main></body></html>\n',
  'app.js': 'const talks = [];\n',
};

/** index.html + a 45KB app.js: the VFS is over the 40KB full-text budget. */
function overBudgetFiles(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'index.html': `<!doctype html>\n<html><body>${'i'.repeat(2000)}</body></html>\n`,
    'app.js': `UNIQUE_BULKY_BODY\n${'x'.repeat(45 * 1024)}\n`,
    ...extra,
  };
}

describe('buildContext — pinned memory file', () => {
  it('puts the memory file first and verbatim when the project fits the budget', () => {
    const bundle = buildContext({
      files: { 'index.html': SMALL_FILES['index.html'] as string, 'app.js': SMALL_FILES['app.js'] as string, [ARCHITECTURE_FILE]: MEMORY },
    });

    expect(bundle.stats.mode).toBe('full');
    expect(bundle.stats.fullTextPaths).toContain(ARCHITECTURE_FILE);
    // First block of the file section, and the whole body — not a summary.
    expect(bundle.filesSection.startsWith(`--- ${ARCHITECTURE_FILE} ---\n${MEMORY}`)).toBe(true);
    expect(bundle.filesSection).toContain('MEMORY_MARKER_STACK');
    expect(bundle.filesSection).toContain('MEMORY_MARKER_DECISION');
    expect(bundle.filesSection.indexOf(`--- ${ARCHITECTURE_FILE} ---`)).toBeLessThan(
      bundle.filesSection.indexOf('--- index.html ---'),
    );
    expect(bundle.stats.memoryPinned).toBe(true);
  });

  it('keeps the memory file complete and pinned when the project VFS is over 40KB', () => {
    const memory = bigMemory();
    const bundle = buildContext({ files: overBudgetFiles({ [ARCHITECTURE_FILE]: memory }) });

    // The precondition the DoD names: this really is the compressed path.
    expect(bundle.stats.totalBytes).toBeGreaterThan(VFS_FULL_TEXT_BUDGET);
    expect(bundle.stats.mode).toBe('compressed');
    // …and the memory file is still there, whole, at the top.
    expect(bundle.stats.fullTextPaths).toContain(ARCHITECTURE_FILE);
    expect(bundle.stats.summarisedPaths).not.toContain(ARCHITECTURE_FILE);
    expect(bundle.filesSection.startsWith(`--- ${ARCHITECTURE_FILE} ---\n${memory}`)).toBe(true);
    expect(bundle.filesSection).toContain('MEMORY_HEAD_STACK');
    expect(bundle.filesSection).toContain('MEMORY_TAIL_DECISION');
    // Not degraded to the summary form anywhere in the section.
    expect(bundle.filesSection).not.toMatch(/ARCHITECTURE\.md \(\d+ lines, \d+ bytes\)/);

    // Pinned above the verbatim entry file and above the summarised remainder.
    const memoryAt = bundle.filesSection.indexOf(`--- ${ARCHITECTURE_FILE} ---`);
    const entryAt = bundle.filesSection.indexOf('--- index.html ---');
    const summariesAt = bundle.filesSection.indexOf('--- other files (summarised');
    expect(memoryAt).toBeGreaterThanOrEqual(0);
    expect(memoryAt).toBeLessThan(entryAt);
    expect(memoryAt).toBeLessThan(summariesAt);
    expect(bundle.stats.memoryPinned).toBe(true);
    // The business file is still summarised: the pin did not turn the budget off.
    expect(bundle.filesSection).not.toContain('UNIQUE_BULKY_BODY');
    expect(bundle.filesSection).toMatch(/app\.js \(\d+ lines, \d+ bytes\)/);
  });

  it('treats a nested memory file as an ordinary project file', () => {
    const bundle = buildContext({
      files: overBudgetFiles({ 'docs/ARCHITECTURE.md': MEMORY }),
    });

    expect(bundle.stats.mode).toBe('compressed');
    expect(bundle.stats.summarisedPaths).toContain('docs/ARCHITECTURE.md');
    expect(bundle.filesSection).not.toContain('MEMORY_MARKER_STACK');
    expect(bundle.stats.memoryPinned).toBe(false);
  });

  it('leaves a project without a memory file exactly as it was', () => {
    const bundle = buildContext({ files: SMALL_FILES });

    expect(bundle.stats.mode).toBe('full');
    expect(bundle.filesSection.startsWith('--- index.html ---\n')).toBe(true);
    expect(bundle.stats.fullTextPaths.sort()).toEqual(['app.js', 'index.html']);
    expect(bundle.stats.memoryPinned).toBe(false);
  });
});
