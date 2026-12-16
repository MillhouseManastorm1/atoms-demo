import { describe, expect, it } from 'vitest';
import {
  ARCHITECTURE_FILE,
  MAX_ARCHITECTURE_BYTES,
  MAX_FILES,
  MAX_TOTAL_FILES,
  validateProjectFiles,
} from '@/lib/files';
import { mergeAndValidate } from '@/lib/runtime/parser';

/**
 * S15-02 gate: the eight project files stay untouched, the root ARCHITECTURE.md
 * gets one slot of its own (9 entries in total, never 9 project files) and the
 * memory file has its own 8KB budget.
 */

/** `count` project files, `index.html` first so the entry check always passes. */
function projectFiles(count: number): Record<string, string> {
  const files: Record<string, string> = { 'index.html': '<!doctype html>\n<html><body><h1>ok</h1></body></html>\n' };
  for (let index = 1; index < count; index += 1) files[`file-${index}.css`] = 'body { color: #111; }\n';
  return files;
}

describe('project file quota', () => {
  it(`accepts exactly ${MAX_FILES} project files`, () => {
    const result = validateProjectFiles(projectFiles(MAX_FILES));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.files)).toHaveLength(MAX_FILES);
  });

  it('accepts eight project files plus the memory file (9 entries)', () => {
    const snapshot = { ...projectFiles(MAX_FILES), [ARCHITECTURE_FILE]: '# Notes\n\n- entry: index.html\n' };
    expect(Object.keys(snapshot)).toHaveLength(MAX_TOTAL_FILES);

    const result = validateProjectFiles(snapshot);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.files)).toHaveLength(MAX_TOTAL_FILES);
    expect(result.files[ARCHITECTURE_FILE]).toBe(snapshot[ARCHITECTURE_FILE]);
  });

  it('rejects nine project files even though nine entries would fit', () => {
    const snapshot = projectFiles(MAX_FILES + 1);
    expect(Object.keys(snapshot)).toHaveLength(MAX_TOTAL_FILES);

    const result = validateProjectFiles(snapshot);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain(`at most ${MAX_FILES} project files`);
    expect(result.message).toContain(ARCHITECTURE_FILE);
  });

  it('rejects eight project files plus a nested ARCHITECTURE.md (the slot is root-only)', () => {
    const snapshot = { ...projectFiles(MAX_FILES), 'docs/ARCHITECTURE.md': '# Nested notes\n' };

    const result = validateProjectFiles(snapshot);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain(`at most ${MAX_FILES} project files`);
  });

  it('rejects more than nine entries in total', () => {
    const snapshot = { ...projectFiles(MAX_FILES), [ARCHITECTURE_FILE]: '# Notes\n', 'extra.css': 'a {}\n' };

    const result = validateProjectFiles(snapshot);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('at most');
  });

  it('normalises ./ARCHITECTURE.md onto the same single slot', () => {
    const snapshot = { ...projectFiles(MAX_FILES), './ARCHITECTURE.md': '# Notes\n' };

    const result = validateProjectFiles(snapshot);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.files[ARCHITECTURE_FILE]).toBe('# Notes\n');
    expect(result.files['./ARCHITECTURE.md']).toBeUndefined();
  });
});

describe('memory file budget', () => {
  it(`accepts a memory file of exactly ${MAX_ARCHITECTURE_BYTES} bytes`, () => {
    const body = 'x'.repeat(MAX_ARCHITECTURE_BYTES);
    const result = validateProjectFiles({ ...projectFiles(1), [ARCHITECTURE_FILE]: body });
    expect(result.ok).toBe(true);
  });

  it(`rejects a memory file over ${MAX_ARCHITECTURE_BYTES} bytes while a project file of that size is fine`, () => {
    const overBudget = 'x'.repeat(MAX_ARCHITECTURE_BYTES + 1);

    const memory = validateProjectFiles({ ...projectFiles(1), [ARCHITECTURE_FILE]: overBudget });
    expect(memory.ok).toBe(false);
    if (memory.ok) return;
    expect(memory.message).toContain(ARCHITECTURE_FILE);
    expect(memory.message).toContain(String(MAX_ARCHITECTURE_BYTES));

    // Same byte count in a project file is accepted: the 8KB cap is memory-only.
    const business = validateProjectFiles({ ...projectFiles(1), 'big.css': overBudget });
    expect(business.ok).toBe(true);
  });
});

describe('reserved paths', () => {
  it('rejects the .atoms/ directory reserved for a later release', () => {
    const result = validateProjectFiles({ ...projectFiles(1), '.atoms/notes.md': '# notes\n' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('invalid file path');
  });
});

describe('merge path honours the same quota', () => {
  it('accepts a run that adds the memory file to a full eight-file project', () => {
    const result = mergeAndValidate(projectFiles(MAX_FILES), {
      [ARCHITECTURE_FILE]: '# Notes\n\n- keep the entry at index.html\n',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.files)).toHaveLength(MAX_TOTAL_FILES);
  });

  it('rejects a run that grows a full project to nine project files', () => {
    const result = mergeAndValidate(projectFiles(MAX_FILES), { [ARCHITECTURE_FILE]: '# N\n', 'extra.css': 'a {}\n' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('at most');
  });
});
