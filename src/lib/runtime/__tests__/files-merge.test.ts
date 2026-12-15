import { describe, expect, it } from 'vitest';
import { MAX_FILE_BYTES } from '@/lib/files';
import { mergeAndValidate, mergeChangedFiles } from '@/lib/runtime/parser';

/**
 * §8 gate: incremental VFS merge keeps unmentioned files, path traversal and
 * oversize snapshots are blocked.
 */

const CURRENT = {
  'index.html': '<!doctype html>\n<html><body><h1>Old</h1></body></html>\n',
  'styles.css': 'body { color: #111; }\n',
  'app.js': 'console.log("old");\n',
};

describe('mergeChangedFiles', () => {
  it('keeps files the model did not mention', () => {
    const merged = mergeChangedFiles(CURRENT, {
      'index.html': '<!doctype html>\n<html><body><h1>New</h1></body></html>\n',
    });

    expect(merged['styles.css']).toBe(CURRENT['styles.css']);
    expect(merged['app.js']).toBe(CURRENT['app.js']);
    expect(merged['index.html']).toContain('<h1>New</h1>');
    expect(Object.keys(merged)).toHaveLength(3);
  });

  it('drops files listed in deletedFiles', () => {
    const merged = mergeChangedFiles(CURRENT, {}, ['app.js']);
    expect(Object.keys(merged).sort()).toEqual(['index.html', 'styles.css']);
  });
});

describe('mergeAndValidate', () => {
  it('accepts an incremental change and returns the merged snapshot', () => {
    const result = mergeAndValidate(CURRENT, { 'app.js': 'console.log("new");\n' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.files['app.js']).toBe('console.log("new");\n');
    expect(result.files['index.html']).toBe(CURRENT['index.html']);
  });

  it('rejects a run that changed nothing', () => {
    const result = mergeAndValidate(CURRENT, {});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('no file changes');
  });

  it('rejects path traversal in a changed file', () => {
    const result = mergeAndValidate(CURRENT, { '../escape.js': 'alert(1)' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('invalid file path');
  });

  it('rejects an absolute path', () => {
    const result = mergeAndValidate(CURRENT, { '/etc/passwd.js': 'alert(1)' });
    expect(result.ok).toBe(false);
  });

  it('rejects a disallowed extension', () => {
    const result = mergeAndValidate(CURRENT, { 'payload.exe': 'MZ' });
    expect(result.ok).toBe(false);
  });

  it('rejects a single file over the per-file budget', () => {
    const huge = `<!-- ${'x'.repeat(MAX_FILE_BYTES)} -->`;
    const result = mergeAndValidate(CURRENT, { 'index.html': huge });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('exceeds');
  });

  it('rejects a snapshot over the total budget', () => {
    const chunk = 'y'.repeat(70 * 1024);
    const changed: Record<string, string> = {
      'index.html': `<!-- ${chunk} -->`,
      'a.css': `.a{content:"${chunk}"}`,
      'b.js': `// ${chunk}`,
      'c.md': `# ${chunk}`,
    };
    const result = mergeAndValidate(CURRENT, changed);
    expect(result.ok).toBe(false);
  });

  it('rejects a snapshot without a usable index.html', () => {
    const result = mergeAndValidate(CURRENT, { 'index.html': '   ' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('index.html');
  });

  it('rejects more than the allowed number of files', () => {
    const changed: Record<string, string> = { 'index.html': '<p>ok</p>' };
    for (let index = 0; index < 9; index += 1) changed[`extra-${index}.css`] = 'a{}';
    const result = mergeAndValidate(CURRENT, changed);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('at most');
  });
});
