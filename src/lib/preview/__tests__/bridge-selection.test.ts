import { describe, expect, it } from 'vitest';
import { buildBridgeScript } from '@/lib/preview/bridge';
import { guardBridgeMessage } from '@/lib/preview/bridge-guard';

/**
 * M4 §2 P1.5 — Select Element mode.
 *
 * The downgraded Visual Edit still crosses the same trust boundary as every other
 * bridge message: the payload has to come from this frame, carry the token minted
 * for this render, and match the schema. These tests pin both ends of that: what
 * the injected script is allowed to post, and what the parent will accept.
 */

const TOKEN = 'a'.repeat(36);
const PROJECT = 'p_demo_1';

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

const VALID_SELECTION = {
  type: 'selection',
  token: TOKEN,
  projectId: PROJECT,
  selector: 'main > section:nth-of-type(2) > div:nth-of-type(1)',
  tagName: 'div',
  textContent: 'Confirmed',
  outerHTML: '<div class="stat"><span class="value">3</span></div>',
};

describe('bridge guard — element selection', () => {
  it('accepts a selection that carries the current token', () => {
    const result = guard(VALID_SELECTION);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message.type).toBe('selection');
      if (result.message.type === 'selection') {
        expect(result.message.selector).toBe(VALID_SELECTION.selector);
        expect(result.message.tagName).toBe('div');
      }
    }
  });

  it('rejects a selection minted for a different render (stale token)', () => {
    const result = guard({ ...VALID_SELECTION, token: 'b'.repeat(36) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('token');
  });

  it('rejects a selection for a different project', () => {
    const result = guard({ ...VALID_SELECTION, projectId: 'p_other' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('shape');
  });

  it('rejects a selection that arrives from another window', () => {
    const result = guard(VALID_SELECTION, { event: { source: {}, origin: 'null', data: VALID_SELECTION } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('source');
  });

  it('rejects an empty selector and an oversized outerHTML', () => {
    expect(guard({ ...VALID_SELECTION, selector: '' }).ok).toBe(false);
    const huge = { ...VALID_SELECTION, outerHTML: 'x'.repeat(20_001) };
    expect(guard(huge).ok).toBe(false);
  });

  it('accepts the mode on/off notice the frame raises itself', () => {
    const result = guard({ type: 'selection-mode', token: TOKEN, projectId: PROJECT, enabled: false });
    expect(result.ok).toBe(true);
    if (result.ok && result.message.type === 'selection-mode') {
      expect(result.message.enabled).toBe(false);
    }
  });
});

describe('injected bridge script — selection controller', () => {
  const script = buildBridgeScript({ token: TOKEN, projectId: PROJECT, storageSeed: { local: {}, session: {} } });

  it('installs hover highlighting, click capture and the parent control channel', () => {
    expect(script).toContain('selection-mode');
    expect(script).toContain('type: "selection"');
    expect(script).toContain('atoms.select');
    expect(script).toContain('mouseover');
    expect(script).toContain('2px solid #4F6BFF');
  });

  it('only obeys control messages that come from the parent with the token', () => {
    expect(script).toContain('event.source !== parent');
    expect(script).toContain('data.token !== TOKEN');
  });

  it('never serialises the iframe document into the message', () => {
    // outerHTML is capped so a whole page cannot travel through the bridge.
    expect(script).toContain('html.slice(0, 2000)');
    expect(script).not.toContain('document.documentElement.outerHTML');
  });

  it('captures the author markup, not the hover highlight', () => {
    // The outline is applied for the hover effect and must be gone from the
    // outerHTML the parent receives, otherwise the model is asked to keep it.
    expect(script).toContain('removeAttribute("style")');
    const clickHandler = script.slice(script.indexOf('"click"'));
    expect(clickHandler.indexOf('restoreHighlight()')).toBeLessThan(
      clickHandler.indexOf('summarise(target)'),
    );
  });
});
