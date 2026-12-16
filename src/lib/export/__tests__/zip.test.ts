import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { AppError } from '@/lib/errors';
import {
  buildSourceExportZip,
  contentDispositionHeader,
  EXPORT_README_NAME,
  safeExportFilename,
  safeExportSlug,
} from '../zip';

describe('safeExportSlug & safeExportFilename (§D7 ASCII safety)', () => {
  it('normalises ASCII titles and strips unsafe header characters', () => {
    expect(safeExportSlug('Crewboard 2026')).toBe('crewboard-2026');
    expect(safeExportFilename('Crewboard 2026', 3)).toBe('crewboard-2026-v3.zip');
    expect(safeExportFilename('My "App"\r\n../../evil', 2)).toBe('my-app-evil-v2.zip');
  });

  it('falls back to atoms-project for purely non-ASCII or empty titles', () => {
    expect(safeExportFilename('极简任务看板', 4)).toBe('atoms-project-v4.zip');
    expect(safeExportFilename('   ', 1)).toBe('atoms-project-v1.zip');
  });

  it('emits strict ASCII Content-Disposition header', () => {
    const filename = safeExportFilename('Café App — Demo!', 5);
    expect(filename).toBe('cafe-app-demo-v5.zip');
    expect(contentDispositionHeader(filename)).toBe('attachment; filename="cafe-app-demo-v5.zip"');
  });
});

describe('buildSourceExportZip (§S15-09)', () => {
  it('places all draft files at ZIP root and appends README.txt with exact contents', () => {
    const files = {
      'index.html': '<!doctype html><html><body><h1>Hello</h1></body></html>',
      'styles.css': 'body { color: #111; }',
      'app.js': 'console.log("ok");',
      'ARCHITECTURE.md': '# Notes\n## Stack\n- Vanilla JS\n',
    };
    const exportedAt = new Date('2026-12-16T09:00:00.000Z');
    const archive = buildSourceExportZip({
      title: 'Crewboard 2026',
      versionNumber: 4,
      files,
      exportedAt,
    });

    expect(archive.filename).toBe('crewboard-2026-v4.zip');
    // Standard ZIP local file header magic: PK\x03\x04
    expect(archive.bytes[0]).toBe(0x50);
    expect(archive.bytes[1]).toBe(0x4b);

    const unzipped = unzipSync(archive.bytes);
    const paths = Object.keys(unzipped).sort();
    expect(paths).toEqual(['ARCHITECTURE.md', EXPORT_README_NAME, 'app.js', 'index.html', 'styles.css']);

    for (const [path, expected] of Object.entries(files)) {
      expect(strFromU8(unzipped[path]!)).toBe(expected);
    }

    const readme = strFromU8(unzipped[EXPORT_README_NAME]!);
    expect(readme).toContain('Crewboard 2026 (Version 4)');
    expect(readme).toContain('Source Export');
    expect(readme).toContain('Standalone Export');
    expect(readme).toContain('index.html');
    expect(readme).toContain('2026-12-16T09:00:00.000Z');
  });

  it('rejects path traversal and unsafe paths', () => {
    const badInputs: Array<Record<string, string>> = [
      { '../escape.html': 'bad' },
      { '/etc/passwd.js': 'bad' },
      { 'sub\\evil.js': 'bad' },
      { '.atoms/secret.md': 'bad' },
      { 'shell.exe': 'bad' },
    ];
    for (const bad of badInputs) {
      expect(() =>
        buildSourceExportZip({ title: 'Test', versionNumber: 1, files: bad }),
      ).toThrow(AppError);
    }
  });
});
