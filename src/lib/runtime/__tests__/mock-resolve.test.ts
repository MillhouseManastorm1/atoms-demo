import { describe, expect, it, beforeEach } from 'vitest';
import { AppError } from '@/lib/errors';
import { SEED_PROJECTS } from '@/lib/seed/fixtures';
import {
  applyMinimalRepair,
  MockRuntime,
  parseFailurePlan,
  resetMockResolveAttempts,
} from '../mock';
import type { AgentRunInput, AgentRunOutput } from '../types';

/**
 * M3 gate: `MOCK_LLM=1` must be able to (a) actually repair the Crash Lab
 * fixture's null dereference and (b) fail on demand so the §7.2-6 signature
 * circuit can be driven end to end.
 */

const CRASH = SEED_PROJECTS.find((seed) => seed.seedKey === 'crash-lab');
if (!CRASH) throw new Error('the crash-lab seed fixture is missing');
const crashFiles = CRASH.versions[0]?.files ?? {};
const appJs = crashFiles['app.js'] ?? '';

/** Runs the fixture's app.js against a DOM stub where #cart-toggle is absent. */
function runFixtureAgainstBrokenDom(source: string): void {
  const listeners: Record<string, () => void> = {};
  const cartCount = { textContent: '' };
  const fakeDocument = {
    querySelector: (selector: string) =>
      selector === '#cart-count' ? cartCount : null, // #cart-toggle is missing on purpose
    addEventListener: (name: string, handler: () => void) => {
      listeners[name] = handler;
    },
    body: { classList: { toggle: () => undefined } },
  };
  const fakeLocalStorage = { getItem: () => null, setItem: () => undefined };

  // eslint-disable-next-line no-new-func
  new Function('document', 'localStorage', 'window', source)(
    fakeDocument,
    fakeLocalStorage,
    {},
  );
  listeners['DOMContentLoaded']?.();
}

function resolveInput(
  overrides: { message?: string; source?: string; signature?: string; files?: Record<string, string> } = {},
): AgentRunInput {
  return {
    runId: 'run-test',
    requestId: 'req-test',
    workspaceId: 'w_test',
    projectId: 'p_test',
    mode: 'engineer',
    trigger: 'resolve',
    prompt: 'Fix the runtime error captured from the preview.',
    currentFiles: overrides.files ?? crashFiles,
    recentMessages: [],
    versionHistory: [],
    runtimeError: {
      signature: overrides.signature ?? 'sig-a',
      message: overrides.message ?? "Cannot read properties of null (reading 'addEventListener')",
      source: overrides.source ?? 'about:srcdoc',
      line: 17,
      column: 3,
      stack: 'TypeError: Cannot read properties of null (reading \'addEventListener\')',
    },
  } as AgentRunInput;
}

async function runMock(input: AgentRunInput): Promise<{ output: AgentRunOutput; events: string[] }> {
  const runtime = new MockRuntime();
  const events: string[] = [];
  const output = await runtime.run(
    input,
    (event) => events.push(event.type),
    new AbortController().signal,
  );
  return { output, events };
}

describe('MockRuntime — resolve repair', () => {
  beforeEach(() => {
    process.env.MOCK_RUN_DURATION_MS = '1';
    resetMockResolveAttempts();
  });

  it('the fixture really does throw a TypeError in a DOM without #cart-toggle', () => {
    expect(() => runFixtureAgainstBrokenDom(appJs)).toThrow(/addEventListener/);
  });

  it('inserts an early-return guard and the repaired file stops throwing', async () => {
    const { output, events } = await runMock(resolveInput());
    expect(output.outcome).toBe('files_updated');
    if (output.outcome !== 'files_updated') throw new Error('unreachable');

    const repaired = output.changedFiles['app.js'];
    expect(repaired).toBeTypeOf('string');
    expect(repaired).toContain('if (!toggle) return;');
    expect(repaired.indexOf('if (!toggle) return;')).toBeLessThan(
      repaired.indexOf('toggle.addEventListener'),
    );
    expect(events).toContain('file.start');
    expect(events).toContain('file.end');
    expect(events).toContain('plan');

    // The whole point of the repair: the same DOM no longer throws.
    expect(() => runFixtureAgainstBrokenDom(repaired as string)).not.toThrow();
  });

  it('applyMinimalRepair is idempotent but still returns changed bytes per pass', () => {
    const first = applyMinimalRepair(appJs, 1);
    expect(first.guardInserted).toBe(true);
    const second = applyMinimalRepair(first.content, 2);
    expect(second.guardInserted).toBe(false);
    expect(second.alreadyGuarded).toBe(true);
    expect(second.content).not.toBe(first.content); // the pass marker makes the write real
  });

  it('refuses honestly when nothing looks like a null element lookup', async () => {
    await expect(
      runMock(
        resolveInput({
          files: { 'index.html': '<!doctype html><html></html>', 'app.js': 'const x = 1;\n' },
          signature: 'sig-unrepairable',
        }),
      ),
    ).rejects.toThrow(/found no element lookup|with no null-lookup guard/i);
  });
});

describe('MockRuntime — deterministic failure plan (§7.2-6 wiring)', () => {
  beforeEach(() => {
    process.env.MOCK_RUN_DURATION_MS = '1';
    resetMockResolveAttempts();
  });

  it('parses the marker and ignores everything else', () => {
    expect(parseFailurePlan('MOCK_FORCE_FAILURE:1,3 boom')).toEqual([1, 3]);
    expect(parseFailurePlan('ordinary TypeError')).toBeNull();
    expect(parseFailurePlan('MOCK_FORCE_FAILURE:none')).toBeNull();
  });

  it('fails exactly the listed attempts and succeeds on the others', async () => {
    const input = resolveInput({
      message: 'MOCK_FORCE_FAILURE:1,3 injected',
      signature: 'sig-plan',
    });

    await expect(runMock(input)).rejects.toThrow(AppError);
    const second = await runMock(input);
    expect(second.output.outcome).toBe('files_updated');
    await expect(runMock(input)).rejects.toThrow(/forced a resolve failure on attempt 3/);
  });
});
