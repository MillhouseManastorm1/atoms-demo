import { describe, expect, it } from 'vitest';
import {
  AtomsStreamParser,
  mergeAndValidate,
  parseAssistantOutput,
  stripCodeFences,
  type ParserEvent,
} from '@/lib/runtime/parser';

/**
 * §8 gate: single chunk / chunk-split tags / three path quote forms /
 * Markdown fence stripping / missing closing tag.
 */

const SAMPLE = `Here is my plan.
<atoms_plan>Add a hero section</atoms_plan>
<atoms_file path="index.html">
<!doctype html>
<html><body><h1>Hi</h1></body></html>
</atoms_file>
<atoms_file path='styles.css'>
body { color: #111; }
</atoms_file>
<atoms_file path=app.js>
console.log('hi');
</atoms_file>
<atoms_summary>Added a hero section.</atoms_summary>
<atoms_suggestions>["Add dark mode","Add keyboard shortcuts","Export JSON"]</atoms_suggestions>`;

describe('AtomsStreamParser — single chunk', () => {
  it('parses plan, every file, summary and the three suggestions', () => {
    const events: ParserEvent[] = [];
    const result = parseAssistantOutput(SAMPLE, { onEvent: (event) => events.push(event) });

    expect(result.errors).toEqual([]);
    expect(result.plan).toBe('Add a hero section');
    expect(result.summary).toBe('Added a hero section.');
    expect(result.suggestions).toHaveLength(3);
    expect(Object.keys(result.files).sort()).toEqual(['app.js', 'index.html', 'styles.css']);
    expect(result.files['index.html']).toContain('<h1>Hi</h1>');
    expect(result.files['app.js']).toContain("console.log('hi')");

    // file.end is only emitted for blocks that closed, one per path.
    const ends = events.filter((event) => event.type === 'file.end');
    expect(ends.map((event) => (event as { path: string }).path).sort()).toEqual([
      'app.js',
      'index.html',
      'styles.css',
    ]);
  });
});

describe('AtomsStreamParser — chunk-split tags', () => {
  it('produces the same result when fed one character at a time', () => {
    const parser = new AtomsStreamParser();
    for (const char of SAMPLE) parser.push(char);
    const result = parser.finish();

    expect(result.errors).toEqual([]);
    expect(result.plan).toBe('Add a hero section');
    expect(result.summary).toBe('Added a hero section.');
    expect(Object.keys(result.files).sort()).toEqual(['app.js', 'index.html', 'styles.css']);
    expect(result.files['index.html']).toContain('<h1>Hi</h1>');
  });

  it('holds back a closing tag that straddles two chunks', () => {
    const parser = new AtomsStreamParser();
    // Split exactly inside `</atoms_` + `file>`.
    const pivot = SAMPLE.indexOf('</atoms_file>');
    parser.push(SAMPLE.slice(0, pivot + 9));
    parser.push(SAMPLE.slice(pivot + 9));
    const result = parser.finish();

    expect(result.errors).toEqual([]);
    expect(result.files['index.html']).toContain('<h1>Hi</h1>');
    expect(result.files['index.html']).not.toContain('</atoms_');
  });

  it('streams file.delta chunks that reassemble into the file', () => {
    const deltas: Record<string, string> = {};
    const instrumented = new AtomsStreamParser({
      onEvent: (event) => {
        if (event.type === 'file.delta') deltas[event.path] = (deltas[event.path] ?? '') + event.chunk;
      },
    });
    for (const char of SAMPLE) instrumented.push(char);
    const result = instrumented.finish();

    for (const path of Object.keys(result.files)) {
      const streamed = (deltas[path] ?? '').trim();
      const final = (result.files[path] ?? '').trim();
      // The stream may trail the final body by the held-back fence window, but it
      // must never invent content nor lose the middle.
      const consistent = final.startsWith(streamed) || streamed.startsWith(final);
      expect(consistent, `path=${path} streamed=${JSON.stringify(streamed)} final=${JSON.stringify(final)}`).toBe(
        true,
      );
    }
  });
});

describe('AtomsStreamParser — path attribute forms', () => {
  it('accepts double, single and unquoted paths and normalises them', () => {
    const output = [
      '<atoms_file path="a.css">a{}</atoms_file>',
      "<atoms_file path='b.js'>b()</atoms_file>",
      '<atoms_file path=./c.md># c</atoms_file>',
      '<atoms_file path="index.html"><p>x</p></atoms_file>',
    ].join('\n');
    const result = parseAssistantOutput(output);

    expect(result.errors).toEqual([]);
    expect(Object.keys(result.files).sort()).toEqual(['a.css', 'b.js', 'c.md', 'index.html']);
  });

  it('rejects a traversal path and never reports it as written', () => {
    const events: ParserEvent[] = [];
    const result = parseAssistantOutput(
      '<atoms_file path="../evil.js">nope</atoms_file>',
      { onEvent: (event) => events.push(event) },
    );

    expect(result.files).toEqual({});
    expect(result.errors.join(' ')).toContain('invalid file path');
    expect(events.filter((event) => event.type === 'file.end')).toHaveLength(0);
  });
});

describe('AtomsStreamParser — Markdown fences', () => {
  it('strips a fence that wraps the whole file body', () => {
    const output = [
      '<atoms_file path="index.html">',
      '```html',
      '<!doctype html>',
      '<html><body>ok</body></html>',
      '```',
      '</atoms_file>',
    ].join('\n');
    const result = parseAssistantOutput(output);

    expect(result.errors).toEqual([]);
    expect(result.files['index.html']).toBe('<!doctype html>\n<html><body>ok</body></html>');
    expect(result.files['index.html']).not.toContain('```');
  });

  it('strips a fence even when the closing fence is split across chunks', () => {
    const output = '<atoms_file path="app.js">\n```js\nconsole.log(1);\n```\n</atoms_file>';
    const parser = new AtomsStreamParser();
    for (const char of output) parser.push(char);
    const result = parser.finish();
    expect(result.files['app.js']).toBe('console.log(1);');
  });

  it('stripCodeFences leaves an unfenced body byte-identical', () => {
    const body = 'const a = 1;\nconst b = 2;\n';
    expect(stripCodeFences(body)).toBe(body);
  });
});

describe('AtomsStreamParser — missing closing tag', () => {
  it('reports an unclosed block and produces no file', () => {
    const events: ParserEvent[] = [];
    const parser = new AtomsStreamParser({ onEvent: (event) => events.push(event) });
    parser.push('<atoms_file path="index.html">\n<p>never closed</p>\n');
    const result = parser.finish();

    expect(result.errors.join(' ')).toContain('unclosed <atoms_file>');
    expect(result.files).toEqual({});
    // The block opened, so file.start is honest; file.end must not appear.
    expect(events.filter((event) => event.type === 'file.start')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'file.end')).toHaveLength(0);
  });

  it('reports a completely tagless answer as an error', () => {
    const result = parseAssistantOutput('I could not do that, sorry.');
    expect(result.errors.join(' ')).toContain('no <atoms_file> block');
  });

  it('an unclosed block makes the merged snapshot unshippable', () => {
    const parser = new AtomsStreamParser();
    parser.push('<atoms_file path="index.html">\n<p>half a file</p>');
    const result = parser.finish();
    const merged = mergeAndValidate({ 'index.html': '<p>old</p>' }, result.files);
    expect(merged.ok).toBe(false);
  });
});
