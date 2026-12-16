import { afterEach, describe, expect, it, vi } from 'vitest';

import { copyText, readCopyEnvironment, resolveCopyStrategy } from '../clipboard';

/**
 * S15-07 — the copy strategy that has to work on a plain-HTTP origin.
 *
 * The DoD is "clicking copy over the HTTP public IP really lands in the clipboard",
 * and the reason that is not free is that `navigator.clipboard` does not exist on an
 * insecure origin. These tests pin the decision table and prove the legacy branch
 * actually selects the textarea and calls `document.execCommand('copy')`. The real
 * clipboard is verified in docs/evidence/s15-07-browser.log by pasting into a
 * textarea with a real Ctrl+V.
 */

/** Minimal DOM surface the fallback touches — no jsdom, this is all it uses. */
function stubDocument(options: { execResult?: boolean | (() => boolean); throwOnCopy?: boolean } = {}) {
  const appended: Array<Record<string, unknown>> = [];
  const state = { execCalls: 0, removed: 0, selectedRange: [0, 0] as [number, number] };
  const area: Record<string, unknown> = {
    value: '',
    dataset: {},
    style: {},
    setAttribute: () => undefined,
    focus: () => undefined,
    select: () => undefined,
    setSelectionRange: (start: number, end: number) => {
      state.selectedRange = [start, end];
    },
    remove: () => {
      state.removed += 1;
    },
  };
  vi.stubGlobal('document', {
    createElement: (tag: string) => {
      expect(tag).toBe('textarea');
      return area;
    },
    body: {
      appendChild: (node: unknown) => {
        appended.push(node as Record<string, unknown>);
      },
    },
    getSelection: () => null,
    execCommand: (command: string) => {
      expect(command).toBe('copy');
      state.execCalls += 1;
      if (options.throwOnCopy) throw new Error('execCommand is not allowed here');
      if (typeof options.execResult === 'function') return options.execResult();
      return options.execResult ?? true;
    },
  });
  return { area, state, appended };
}

const noExecEnv = { isSecureContext: false, hasClipboardApi: false, hasExecCommand: false } as const;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('S15-07 copy strategy decision table', () => {
  it('uses the async Clipboard API only in a secure context that has it', () => {
    expect(
      resolveCopyStrategy({ isSecureContext: true, hasClipboardApi: true, hasExecCommand: true }),
    ).toBe('clipboard-api');
  });

  it('falls back to execCommand on an HTTP origin, where navigator.clipboard is absent', () => {
    expect(
      resolveCopyStrategy({ isSecureContext: false, hasClipboardApi: false, hasExecCommand: true }),
    ).toBe('exec-command');
  });

  it('refuses to claim a copy when neither path exists', () => {
    expect(resolveCopyStrategy(noExecEnv)).toBe('none');
  });

  it('reports no environment during server rendering', () => {
    expect(readCopyEnvironment()).toEqual({
      isSecureContext: false,
      hasClipboardApi: false,
      hasExecCommand: false,
    });
  });
});

describe('S15-07 copy execution', () => {
  it('uses the Clipboard API when the environment offers it', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const strategy = await copyText('http://host/p/AbCdEf0123_-xyzw', {
      isSecureContext: true,
      hasClipboardApi: true,
      hasExecCommand: false,
    });
    expect(strategy).toBe('clipboard-api');
    expect(writeText).toHaveBeenCalledWith('http://host/p/AbCdEf0123_-xyzw');
  });

  it('copies through a temporary textarea on the HTTP path', async () => {
    const { state, area, appended } = stubDocument({ execResult: true });
    const strategy = await copyText('http://10.184.224.47:3107/p/AbCdEf0123_-xyzw', {
      isSecureContext: false,
      hasClipboardApi: false,
      hasExecCommand: true,
    });
    expect(strategy).toBe('exec-command');
    expect(state.execCalls).toBe(1);
    // The textarea carried the exact URL and the whole value was selected.
    expect(area.value).toBe('http://10.184.224.47:3107/p/AbCdEf0123_-xyzw');
    expect(state.selectedRange).toEqual([0, 'http://10.184.224.47:3107/p/AbCdEf0123_-xyzw'.length]);
    // …and it was appended to the document, then removed again.
    expect(appended).toHaveLength(1);
    expect(state.removed).toBe(1);
  });

  it('reports none when execCommand returns false, instead of pretending it worked', async () => {
    stubDocument({ execResult: false });
    expect(
      await copyText('http://host/p/AbCdEf0123_-xyzw', {
        isSecureContext: false,
        hasClipboardApi: false,
        hasExecCommand: true,
      }),
    ).toBe('none');
  });

  it('survives an execCommand that throws and still cleans up', async () => {
    const { state } = stubDocument({ throwOnCopy: true });
    const strategy = await copyText('x', {
      isSecureContext: false,
      hasClipboardApi: false,
      hasExecCommand: true,
    });
    expect(strategy).toBe('none');
    expect(state.removed).toBe(1);
  });

  it('falls back to execCommand when the Clipboard API rejects', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new Error('permission denied');
        }),
      },
    });
    const { state } = stubDocument({ execResult: true });
    const strategy = await copyText('http://host/p/AbCdEf0123_-xyzw', {
      isSecureContext: true,
      hasClipboardApi: true,
      hasExecCommand: true,
    });
    expect(strategy).toBe('exec-command');
    expect(state.execCalls).toBe(1);
  });

  it('does not touch the DOM when no strategy is available', async () => {
    const createElement = vi.fn();
    vi.stubGlobal('document', { createElement });
    expect(await copyText('x', noExecEnv)).toBe('none');
    expect(createElement).not.toHaveBeenCalled();
  });
});
