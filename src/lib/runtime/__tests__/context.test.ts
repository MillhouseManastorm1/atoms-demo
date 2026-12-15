import { describe, expect, it } from 'vitest';
import {
  buildContext,
  RECENT_MESSAGE_WINDOW,
  summariseFile,
  VFS_FULL_TEXT_BUDGET,
} from '@/lib/runtime/context';
import type { ChatMessage, VersionSummary } from '@/lib/types';

/**
 * §8 gate: a VFS over 40KB degrades to summaries while keeping index.html and
 * the files this run is about verbatim; the conversation keeps the last 6
 * messages and compresses the rest into version milestones.
 */

function message(index: number, role: 'user' | 'assistant' = 'user'): ChatMessage {
  return {
    id: `m${index}`,
    role,
    agent: role === 'assistant' ? 'Alex' : null,
    content: `message-${index}`,
    events: [],
    versionId: null,
    createdAt: new Date(2026, 0, 1, 0, index).toISOString(),
  };
}

function version(number: number): VersionSummary {
  return {
    id: `p__v${number}`,
    number,
    source: 'ai',
    label: `Version ${number} label`,
    prompt: '',
    createdAt: new Date(2026, 0, 1, 0, number).toISOString(),
    summary: {},
  };
}

describe('buildContext — VFS budget', () => {
  it('injects every file verbatim when the project fits the budget', () => {
    const files = {
      'index.html': '<!doctype html>\n<html><body>hi</body></html>\n',
      'app.js': 'console.log(1);\n',
    };
    const bundle = buildContext({ files });

    expect(bundle.stats.mode).toBe('full');
    expect(bundle.stats.totalBytes).toBeLessThanOrEqual(VFS_FULL_TEXT_BUDGET);
    expect(bundle.stats.fullTextPaths.sort()).toEqual(['app.js', 'index.html']);
    expect(bundle.stats.summarisedPaths).toEqual([]);
    expect(bundle.filesSection).toContain('console.log(1);');
  });

  it('degrades to summaries past 40KB but keeps index.html verbatim', () => {
    const marker = 'UNIQUE_APP_JS_BODY_MARKER';
    const files = {
      'index.html': `<!doctype html>\n<html><body>${'i'.repeat(2000)}</body></html>\n`,
      'app.js': `${marker}\n${'x'.repeat(45 * 1024)}\n`,
    };
    const bundle = buildContext({ files });

    expect(bundle.stats.totalBytes).toBeGreaterThan(VFS_FULL_TEXT_BUDGET);
    expect(bundle.stats.mode).toBe('compressed');
    expect(bundle.stats.fullTextPaths).toContain('index.html');
    expect(bundle.stats.summarisedPaths).toContain('app.js');
    // The bulky body is gone, the summary line remains.
    expect(bundle.filesSection).not.toContain(marker);
    expect(bundle.filesSection).toMatch(/app\.js \(\d+ lines, \d+ bytes\)/);
    expect(bundle.filesSection).toContain('i'.repeat(2000));
  });

  it('keeps focus files verbatim in compressed mode', () => {
    const files = {
      'index.html': `<!doctype html>\n<html><body>${'i'.repeat(2000)}</body></html>\n`,
      'app.js': `FOCUS_MARKER\n${'x'.repeat(45 * 1024)}\n`,
      'styles.css': `body{color:red}\n${'y'.repeat(2000)}`,
    };
    const bundle = buildContext({ files, focusPaths: ['app.js'] });

    expect(bundle.stats.mode).toBe('compressed');
    expect(bundle.stats.fullTextPaths).toContain('app.js');
    expect(bundle.stats.summarisedPaths).toContain('styles.css');
    expect(bundle.filesSection).toContain('FOCUS_MARKER');
  });
});

describe('summariseFile', () => {
  it('renders path, line count, byte count and top symbols', () => {
    const summary = summariseFile(
      'app.js',
      'function alpha() {}\nclass Beta {}\nconst gamma = () => 1;\n',
    );
    expect(summary).toContain('app.js (3 lines');
    expect(summary).toContain('alpha()');
    expect(summary).toContain('Beta');
    expect(summary).toContain('gamma()');
  });

  it('extracts ids and classes from html', () => {
    const summary = summariseFile('index.html', '<div id="hero" class="wrap">x</div>');
    expect(summary).toContain('#hero');
    expect(summary).toContain('.wrap');
  });

  it('extracts css selectors', () => {
    const summary = summariseFile('styles.css', '.card { color: red; }\n#hero { top: 0; }');
    expect(summary).toContain('.card');
    expect(summary).toContain('#hero');
  });
});

describe('buildContext — conversation window', () => {
  it('keeps the last 6 messages and compresses the rest', () => {
    const messages = Array.from({ length: 10 }, (_, index) => message(index));
    const bundle = buildContext({
      files: { 'index.html': '<p>ok</p>' },
      messages,
      versions: [version(1), version(2)],
    });

    expect(bundle.stats.messagesIncluded).toBe(RECENT_MESSAGE_WINDOW);
    expect(bundle.stats.messagesCompressed).toBe(10 - RECENT_MESSAGE_WINDOW);
    // Newest messages survive verbatim.
    expect(bundle.conversationSection).toContain('message-9');
    expect(bundle.conversationSection).toContain('message-4');
    // The oldest ones are gone from the prompt.
    expect(bundle.conversationSection).not.toContain('message-0');
    // Older turns collapse into the version milestone list.
    expect(bundle.conversationSection).toContain('Previous versions: v1 (Version 1 label), v2 (Version 2 label)');
  });

  it('does not add a milestone line when the whole history fits', () => {
    const messages = [message(0), message(1)];
    const bundle = buildContext({ files: { 'index.html': '<p>ok</p>' }, messages });
    expect(bundle.stats.messagesCompressed).toBe(0);
    expect(bundle.conversationSection).not.toContain('Previous versions');
  });
});
