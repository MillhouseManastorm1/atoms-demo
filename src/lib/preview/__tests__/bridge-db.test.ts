import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBridgeScript, DB_REQUEST_TIMEOUT_MS } from '@/lib/preview/bridge';
import { guardBridgeMessage } from '@/lib/preview/bridge-guard';
import { buildSrcDoc, PREVIEW_CSP, PREVIEW_SANDBOX } from '@/lib/preview/srcdoc';
import { alexSystemPrompt, mikeTeamSystemPrompt } from '@/lib/runtime/prompts';
import type { AgentRunInput } from '@/lib/runtime/types';

/**
 * Tier 1 (T1-D2) — `window.atomsDb`.
 *
 * Three things have to hold at once, and each is tested at its own seam:
 *   1. the sandbox keeps NO network path (T1-D1) — the CSP and the sandbox
 *      attribute are pinned, so the SDK cannot quietly become a `fetch` proxy;
 *   2. what the injected SDK posts is exactly what the parent's Zod schema
 *      accepts — asserted by feeding the captured message into the real guard
 *      rather than by matching strings;
 *   3. a request that is never answered is rejected after 10s, so a dead parent
 *      cannot freeze a generated app.
 */

const TOKEN = 'c'.repeat(36);
const PROJECT = 'p_demo_db';

// `guardBridgeMessage` compares `event.source` by identity, so any object stands
// in for the frame window here.
const frameWindow = { name: 'preview-frame' } as unknown as Window;

function guard(data: unknown, overrides: Partial<Parameters<typeof guardBridgeMessage>[0]> = {}) {
  return guardBridgeMessage({
    expectedToken: TOKEN,
    expectedProjectId: PROJECT,
    iframeWindow: frameWindow,
    event: { source: frameWindow, origin: 'null', data },
    ...overrides,
  });
}

type Harness = {
  /** Messages the frame posted to its parent, in order. */
  posted: Record<string, unknown>[];
  window: Record<string, any>;
  /** Deliver a parent → frame message, as the browser would. */
  respond(message: Record<string, unknown>, source?: unknown): void;
  requests(): Record<string, any>[];
};

/**
 * The bridge is a string of browser script, so the only honest test runs that
 * script. `new Function` gives it a fake window, a fake document and a stand-in
 * for `parent`, while `setTimeout` is forwarded at call time so the fake timers
 * installed by a test are the ones the SDK actually uses.
 */
function loadBridge(script?: string): Harness {
  const posted: Record<string, unknown>[] = [];
  const messageListeners: ((event: unknown) => void)[] = [];
  const parentWindow = { postMessage: (message: Record<string, unknown>) => posted.push(message) };

  const documentStub = {
    readyState: 'complete',
    documentElement: { style: { cursor: '' } },
    body: { nodeType: 1 },
    addEventListener: () => undefined,
  };
  const windowStub: Record<string, any> = {
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === 'message') messageListeners.push(listener);
    },
  };

  const source =
    script ??
    buildBridgeScript({
      token: TOKEN,
      projectId: PROJECT,
      storageSeed: { local: {}, session: {} },
    });

  const run = new Function(
    'window',
    'document',
    'parent',
    'location',
    'console',
    'setTimeout',
    'clearTimeout',
    source,
  );
  const noop = () => undefined;
  run(
    windowStub,
    documentStub,
    parentWindow,
    { href: 'about:srcdoc' },
    { log: noop, info: noop, warn: noop, error: noop, debug: noop },
    (fn: () => void, ms?: number) => setTimeout(fn, ms),
    (id: unknown) => clearTimeout(id as number),
  );

  return {
    posted,
    window: windowStub,
    respond(message, sourceWindow = parentWindow) {
      for (const listener of messageListeners) {
        listener({ source: sourceWindow, origin: 'null', data: message });
      }
    },
    requests: () => posted.filter((message) => message.type === 'db.request'),
  };
}

/** A well-formed reply from the parent for a captured request. */
function reply(request: Record<string, any>, body: Record<string, unknown>) {
  return {
    type: 'db.response',
    token: TOKEN,
    projectId: PROJECT,
    requestId: request.requestId,
    ...body,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('sandboxed data SDK — installed surface', () => {
  it('installs window.atomsDb with the four promise methods', () => {
    const harness = loadBridge();
    expect(typeof harness.window.atomsDb).toBe('object');
    expect(Object.keys(harness.window.atomsDb).sort()).toEqual(['create', 'list', 'remove', 'update']);
    for (const method of ['list', 'create', 'update', 'remove']) {
      expect(typeof harness.window.atomsDb[method]).toBe('function');
    }
  });

  it('is not writable, so generated code cannot swap the SDK for a network client', () => {
    const harness = loadBridge();
    expect(() => {
      harness.window.atomsDb = { list: () => fetch('https://example.com') };
    }).toThrow();
    expect(typeof harness.window.atomsDb.list).toBe('function');
  });

  it('pins the timeout at 10s and never opens a network channel (T1-D1)', () => {
    expect(DB_REQUEST_TIMEOUT_MS).toBe(10_000);

    const { srcDoc, csp, sandbox } = buildSrcDoc({
      projectId: PROJECT,
      bridgeToken: TOKEN,
      files: {
        'index.html':
          '<!doctype html><html><head></head><body><script>window.__appRan = true;</script></body></html>',
      },
    });

    expect(csp).toBe(PREVIEW_CSP);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("default-src 'none'");
    expect(sandbox).toBe(PREVIEW_SANDBOX);
    expect(sandbox).not.toContain('allow-same-origin');

    expect(srcDoc).toContain('atomsDb');
    expect(srcDoc).toContain('10000');
    // Injected before the business script, or the app would see `undefined`.
    expect(srcDoc.indexOf('atomsDb')).toBeLessThan(srcDoc.indexOf('window.__appRan'));
    // The SDK must not smuggle a network primitive into the frame.
    expect(srcDoc).not.toContain('XMLHttpRequest');
    expect(srcDoc).not.toContain('new WebSocket');
  });

  it('installs the SDK from the copy actually embedded in the srcDoc', async () => {
    const { srcDoc } = buildSrcDoc({
      projectId: PROJECT,
      bridgeToken: TOKEN,
      files: { 'index.html': '<!doctype html><html><head></head><body></body></html>' },
    });
    const embedded = /<script data-atoms-bridge="1">([\s\S]*?)<\/script>/.exec(srcDoc)?.[1];
    expect(embedded, 'the srcDoc carries no bridge script').toBeTruthy();

    // `escapeInlineScript` only rewrites a closing script tag, which this script
    // does not contain, so the document copy runs verbatim.
    const harness = loadBridge((embedded ?? '').replaceAll('<' + '\\/', '</'));
    expect(typeof harness.window.atomsDb.create).toBe('function');

    const pending = harness.window.atomsDb.create('todos', { title: 'from the document copy' });
    const [request] = harness.requests();
    expect(guard(request).ok).toBe(true);
    harness.respond(reply(request, { ok: true, data: { id: 'r1', title: 'from the document copy' } }));
    await expect(pending).resolves.toEqual({ id: 'r1', title: 'from the document copy' });
  });
});

describe('sandboxed data SDK — the request the parent receives', () => {
  it('posts a db.request that the real guard accepts (list)', async () => {
    const harness = loadBridge();
    const pending = harness.window.atomsDb.list('todos', { limit: 5 });
    const [request] = harness.requests();

    expect(request).toEqual({
      type: 'db.request',
      token: TOKEN,
      projectId: PROJECT,
      requestId: expect.any(String),
      op: 'list',
      collection: 'todos',
      limit: 5,
    });

    // End-to-end: what the frame emits is what the parent's Zod schema takes.
    const verdict = guard(request);
    expect(verdict.ok, JSON.stringify(verdict)).toBe(true);

    harness.respond(reply(request, { ok: true, data: [{ id: 'r1', title: 'ship it' }] }));
    await expect(pending).resolves.toEqual([{ id: 'r1', title: 'ship it' }]);
  });

  it('carries id and data for update, and only id for remove', async () => {
    const harness = loadBridge();

    const update = harness.window.atomsDb.update('todos', 'r1', { done: true });
    const [updateRequest] = harness.requests();
    expect(updateRequest).toMatchObject({ op: 'update', collection: 'todos', id: 'r1', data: { done: true } });
    expect(guard(updateRequest).ok).toBe(true);
    harness.respond(reply(updateRequest, { ok: true, data: { id: 'r1', done: true } }));
    await expect(update).resolves.toEqual({ id: 'r1', done: true });

    const remove = harness.window.atomsDb.remove('todos', 'r1');
    const removeRequest = harness.requests()[1];
    expect(removeRequest).toMatchObject({ op: 'remove', collection: 'todos', id: 'r1' });
    expect(Object.prototype.hasOwnProperty.call(removeRequest, 'data')).toBe(false);
    expect(guard(removeRequest).ok).toBe(true);
    harness.respond(reply(removeRequest, { ok: true, data: { id: 'r1' } }));
    await expect(remove).resolves.toEqual({ id: 'r1' });
  });

  it('gives every call its own requestId, so replies cannot cross over', async () => {
    const harness = loadBridge();
    const first = harness.window.atomsDb.list('todos');
    const second = harness.window.atomsDb.list('notes');
    const [a, b] = harness.requests();
    expect(a.requestId).not.toBe(b.requestId);

    harness.respond(reply(b, { ok: true, data: ['note'] }));
    harness.respond(reply(a, { ok: true, data: ['todo'] }));
    await expect(first).resolves.toEqual(['todo']);
    await expect(second).resolves.toEqual(['note']);
  });

  it('rejects with the code the server sent', async () => {
    const harness = loadBridge();
    const pending = harness.window.atomsDb.create('todos', { title: 'x' });
    const assertion = expect(pending).rejects.toMatchObject({ code: 'DB_UNAVAILABLE', message: 'project is read-only' });
    harness.respond(reply(harness.requests()[0], { ok: false, error: { code: 'DB_UNAVAILABLE', message: 'project is read-only' } }));
    await assertion;
  });

  it('falls back to a generic code when the refusal is malformed', async () => {
    const harness = loadBridge();
    const pending = harness.window.atomsDb.list('todos');
    const assertion = expect(pending).rejects.toMatchObject({ code: 'DB_ERROR' });
    harness.respond(reply(harness.requests()[0], { ok: false }));
    await assertion;
  });
});

describe('sandboxed data SDK — timeouts and hostile replies', () => {
  it('rejects with DB_TIMEOUT only after 10s of silence, and cleans up', async () => {
    vi.useFakeTimers();
    const harness = loadBridge();

    let settled = false;
    const pending = harness.window.atomsDb.list('todos');
    pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    // 1ms short of the deadline: still waiting, as specified.
    await vi.advanceTimersByTimeAsync(DB_REQUEST_TIMEOUT_MS - 1);
    expect(settled).toBe(false);

    const assertion = expect(pending).rejects.toMatchObject({ code: 'DB_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(1);
    await assertion;

    // A reply that arrives after the deadline must not resurrect the request.
    harness.respond(reply(harness.requests()[0], { ok: true, data: ['late'] }));
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.requests()).toHaveLength(1);
  });

  it('ignores a reply minted for another render (stale token)', async () => {
    vi.useFakeTimers();
    const harness = loadBridge();
    let settled = false;
    const pending = harness.window.atomsDb.list('todos');
    pending.catch(() => {
      settled = true;
    });

    const request = harness.requests()[0];
    harness.respond({ ...reply(request, { ok: true, data: ['hijacked'] }), token: 'd'.repeat(36) });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    // …and it still times out normally instead of hanging forever.
    const assertion = expect(pending).rejects.toMatchObject({ code: 'DB_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(DB_REQUEST_TIMEOUT_MS);
    await assertion;
  });

  it('ignores a reply that did not come from the parent window', async () => {
    vi.useFakeTimers();
    const harness = loadBridge();
    let settled = false;
    const pending = harness.window.atomsDb.list('todos');
    pending.catch(() => {
      settled = true;
    });

    harness.respond(reply(harness.requests()[0], { ok: true, data: ['spoofed'] }), { name: 'sibling-frame' });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    const assertion = expect(pending).rejects.toMatchObject({ code: 'DB_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(DB_REQUEST_TIMEOUT_MS);
    await assertion;
  });
});

describe('sandboxed data SDK — arguments checked before the wire', () => {
  it('rejects malformed calls locally instead of burning a 10s timeout', async () => {
    const harness = loadBridge();

    await expect(harness.window.atomsDb.list('')).rejects.toMatchObject({ code: 'DB_INVALID_ARGS' });
    await expect(harness.window.atomsDb.list('Todos')).rejects.toMatchObject({ code: 'DB_INVALID_ARGS' });
    await expect(harness.window.atomsDb.list('9bad name')).rejects.toMatchObject({ code: 'DB_INVALID_ARGS' });
    await expect(harness.window.atomsDb.create('todos', null)).rejects.toMatchObject({ code: 'DB_INVALID_ARGS' });
    await expect(harness.window.atomsDb.create('todos', ['a'])).rejects.toMatchObject({ code: 'DB_INVALID_ARGS' });
    await expect(harness.window.atomsDb.update('todos', '', { a: 1 })).rejects.toMatchObject({ code: 'DB_INVALID_ARGS' });
    await expect(harness.window.atomsDb.remove('todos', 'x'.repeat(121))).rejects.toMatchObject({ code: 'DB_INVALID_ARGS' });

    // None of that reached the parent.
    expect(harness.requests()).toHaveLength(0);
  });

  it('clamps an absurd limit into the range the schema accepts', async () => {
    const harness = loadBridge();
    harness.window.atomsDb.list('todos', { limit: 5000 }).catch(() => undefined);
    harness.window.atomsDb.list('todos', { limit: -3 }).catch(() => undefined);
    harness.window.atomsDb.list('todos', { limit: '10' }).catch(() => undefined);

    const [clamped, ignored, nonNumeric] = harness.requests();
    expect(clamped.limit).toBe(100);
    expect(guard(clamped).ok).toBe(true);
    // A junk limit is dropped rather than sent as-is: the request stays valid.
    expect(ignored.limit).toBeUndefined();
    expect(guard(ignored).ok).toBe(true);
    expect(nonNumeric.limit).toBeUndefined();
    expect(guard(nonNumeric).ok).toBe(true);
  });
});

describe('bridge guard — db.request schema', () => {
  const base = {
    type: 'db.request',
    token: TOKEN,
    projectId: PROJECT,
    requestId: 'r1-abc',
    collection: 'todos',
  };

  it('accepts each operation with its required fields', () => {
    expect(guard({ ...base, op: 'list' }).ok).toBe(true);
    expect(guard({ ...base, op: 'list', limit: 1 }).ok).toBe(true);
    expect(guard({ ...base, op: 'create', data: { title: 'x' } }).ok).toBe(true);
    expect(guard({ ...base, op: 'update', id: 'r1', data: { title: 'y' } }).ok).toBe(true);
    expect(guard({ ...base, op: 'remove', id: 'r1' }).ok).toBe(true);
  });

  it('rejects an operation whose required payload is missing', () => {
    expect(guard({ ...base, op: 'create' }).ok).toBe(false);
    expect(guard({ ...base, op: 'update', data: { title: 'y' } }).ok).toBe(false);
    expect(guard({ ...base, op: 'update', id: 'r1' }).ok).toBe(false);
    expect(guard({ ...base, op: 'remove' }).ok).toBe(false);
    expect(guard({ ...base, op: 'drop' }).ok).toBe(false);
  });

  it('applies exactly the PostgreSQL collection rule, so no name reaches an INSERT it would fail', () => {
    // Mirrors `project_records_collection_check` on the generated migration:
    // ^[a-z0-9_-]{1,40}$ (§T1-D5). If these two ever drift, an app that travels
    // through the bridge dies on a database constraint instead of here.
    for (const collection of ['todos', 'todos_2024', 'log-2024', 'x'.repeat(40)]) {
      expect(guard({ ...base, op: 'list', collection }).ok, collection).toBe(true);
    }
    for (const collection of [
      '',
      'Todos', // uppercase: valid here but rejected by the DB, so it must fail here
      'two words',
      'todos; drop table users',
      'naïve',
      'x'.repeat(41),
    ]) {
      expect(guard({ ...base, op: 'list', collection }).ok, collection).toBe(false);
    }
  });

  it('bounds limit and id instead of trusting the frame', () => {
    expect(guard({ ...base, op: 'list', limit: 0 }).ok).toBe(false);
    expect(guard({ ...base, op: 'list', limit: 101 }).ok).toBe(false);
    expect(guard({ ...base, op: 'list', limit: 2.5 }).ok).toBe(false);
    expect(guard({ ...base, op: 'remove', id: '' }).ok).toBe(false);
    expect(guard({ ...base, op: 'remove', id: 'x'.repeat(121) }).ok).toBe(false);
  });

  it('rejects a record that shadows the prototype chain', () => {
    // `__proto__` survives postMessage as an own property but is swallowed by
    // zod's record copy, so the guard has to catch it on the raw payload.
    const polluted = JSON.parse('{"__proto__":{"isAdmin":true},"title":"x"}');
    expect(Object.prototype.hasOwnProperty.call(polluted, '__proto__')).toBe(true);
    const result = guard({ ...base, op: 'create', data: polluted });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('shape');

    expect(guard({ ...base, op: 'create', data: { constructor: 'x' } }).ok).toBe(false);
    expect(guard({ ...base, op: 'create', data: { prototype: 'x' } }).ok).toBe(false);
  });

  it('keeps the four checks in force for the new type', () => {
    const valid = { ...base, op: 'remove', id: 'r1' };

    const stale = guard({ ...valid, token: 'b'.repeat(36) });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.reason).toBe('token');

    const otherProject = guard({ ...valid, projectId: 'p_other' });
    expect(otherProject.ok).toBe(false);
    if (!otherProject.ok) expect(otherProject.reason).toBe('shape');

    const otherWindow = guard(valid, { event: { source: {}, origin: 'null', data: valid } });
    expect(otherWindow.ok).toBe(false);
    if (!otherWindow.ok) expect(otherWindow.reason).toBe('source');

    const badOrigin = guard(valid, { event: { source: frameWindow, origin: 'https://evil.test', data: valid } });
    expect(badOrigin.ok).toBe(false);
    if (!badOrigin.ok) expect(badOrigin.reason).toBe('origin');
  });

  it('still accepts the runtime events it accepted before', () => {
    expect(guard({ type: 'ready', token: TOKEN, projectId: PROJECT, href: 'about:srcdoc' }).ok).toBe(true);
    expect(guard({ type: 'loaded', token: TOKEN, projectId: PROJECT }).ok).toBe(true);
    expect(guard({ type: 'console', token: TOKEN, projectId: PROJECT, level: 'warn', args: ['hi'] }).ok).toBe(true);
    expect(
      guard({ type: 'storage', token: TOKEN, projectId: PROJECT, kind: 'localStorage', op: 'set', key: 'k', value: 'v' }).ok,
    ).toBe(true);
    expect(guard({ type: 'nonsense', token: TOKEN, projectId: PROJECT }).ok).toBe(false);
  });
});

describe('Alex prompt — window.atomsDb first, localStorage offline', () => {
  const baseInput = {
    runId: 'r1',
    requestId: 'q1',
    workspaceId: 'w1',
    projectId: 'p1',
    trigger: 'prompt',
    prompt: 'Add a todo list that survives a reload.',
    currentFiles: { 'index.html': '<!doctype html><html><body></body></html>' },
    recentMessages: [],
    versionHistory: [],
    mode: 'engineer',
  } as unknown as AgentRunInput;

  it('teaches the four calls and the 10s timeout', () => {
    const prompt = alexSystemPrompt(baseInput);
    expect(prompt).toContain('window.atomsDb');
    expect(prompt).toContain('window.atomsDb.list(collection, { limit: 50 })');
    expect(prompt).toContain('window.atomsDb.create(collection, data)');
    expect(prompt).toContain('window.atomsDb.update(collection, id, data)');
    expect(prompt).toContain('window.atomsDb.remove(collection, id)');
    expect(prompt).toContain('DB_TIMEOUT');
    expect(prompt).toContain('10 seconds');
    expect(prompt).toContain('DB_INVALID_ARGS');
  });

  it('requires the localStorage fallback behind the exact typeof guard', () => {
    const prompt = alexSystemPrompt(baseInput);
    expect(prompt).toContain('typeof window.atomsDb === "undefined"');
    expect(prompt).toContain('localBackend()');
    expect(prompt).toContain('localStorage');
    // The offline ZIP is the reason the fallback exists, so it must be stated.
    expect(prompt).toContain('opened offline by double-clicking index.html');
    expect(prompt).toContain('same four methods');
  });

  it('forbids the network path the CSP already blocks', () => {
    const prompt = alexSystemPrompt(baseInput);
    expect(prompt).toContain("connect-src 'none'");
    expect(prompt).toContain('window.atomsDb is the only way data leaves the frame');
    expect(prompt).not.toContain('fetch()');
  });

  it('tells Mike not to ask for a backend or a hard-coded URL', () => {
    const brief = mikeTeamSystemPrompt();
    expect(brief).toContain('window.atomsDb');
    expect(brief).toContain('Never ask for fetch');
  });
});
