import { describe, expect, it } from 'vitest';
import { ARCHITECTURE_FILE } from '@/lib/files';
import { buildSrcDoc, PREVIEW_CSP } from '@/lib/preview/srcdoc';

/**
 * S15-02 gate: `srcDoc` never inlines a `.md` memory file and never emits a
 * warning about one — ARCHITECTURE.md is a note for the model, not an asset the
 * preview loads, so the Console panel stays quiet.
 */

const MEMORY = '# Architecture\n\n- entry: index.html\n- state: localStorage.prefs\n';

function build(files: Record<string, string>) {
  return buildSrcDoc({ projectId: 'p1', files, bridgeToken: 'token-1' });
}

function mdWarnings(warnings: string[]): string[] {
  return warnings.filter((warning) => warning.toLowerCase().includes('.md'));
}

describe('buildSrcDoc and memory files', () => {
  it('ignores an ARCHITECTURE.md reference without a warning and without inlining it', () => {
    const result = build({
      'index.html': [
        '<!doctype html>',
        '<html>',
        '<head><link rel="stylesheet" href="ARCHITECTURE.md" /></head>',
        '<body><h1>Hello</h1><script src="./ARCHITECTURE.md"></script></body>',
        '</html>',
      ].join('\n'),
      [ARCHITECTURE_FILE]: MEMORY,
    });

    expect(result.warnings).toEqual([]);
    expect(mdWarnings(result.warnings)).toEqual([]);
    expect(result.inlined).not.toContain(ARCHITECTURE_FILE);
    expect(result.inlined.some((path) => path.endsWith('.md'))).toBe(false);
    expect(result.srcDoc).not.toContain('# Architecture');
    expect(result.srcDoc).not.toContain('localStorage.prefs');
    // The document is still a real preview: CSP + bridge survived.
    expect(result.csp).toBe(PREVIEW_CSP);
    expect(result.srcDoc).toContain('Content-Security-Policy');
    expect(result.srcDoc).toContain('data-atoms-bridge="1"');
    expect(result.srcDoc).toContain('<h1>Hello</h1>');
  });

  it('stays silent when the memory file is present but never referenced', () => {
    const result = build({
      'index.html': '<!doctype html>\n<html><head></head><body><h1>Hi</h1></body></html>\n',
      [ARCHITECTURE_FILE]: MEMORY,
    });

    expect(result.warnings).toEqual([]);
    expect(result.inlined).toEqual([]);
  });

  it('still warns about a genuinely broken external asset (silence is .md-only)', () => {
    const result = build({
      'index.html':
        '<!doctype html>\n<html><head><link rel="stylesheet" href="https://cdn.example.com/x.css" /></head><body></body></html>\n',
      [ARCHITECTURE_FILE]: MEMORY,
    });

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('dropped external stylesheet');
    expect(mdWarnings(result.warnings)).toEqual([]);
  });
});
