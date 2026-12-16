/**
 * Clipboard access that survives a plain-HTTP origin (§S15-07).
 *
 * The demo is reached as `http://<public-ip>:<port>` — **not** a secure context —
 * so `navigator.clipboard` does not exist there at all (it is a `[SecureContext]`
 * API). A "copy the public link" button that only knows the async Clipboard API is
 * therefore dead on arrival exactly where it matters most, which is why the DoD
 * for this card says "HTTP IP 下点击复制真进剪贴板".
 *
 * The strategy is picked at call time:
 *
 *   1. secure context AND `navigator.clipboard.writeText` → `'clipboard-api'`;
 *   2. otherwise a `textarea` + `document.execCommand('copy')` → `'exec-command'`
 *      (still honoured on http, and the click itself is the required user gesture);
 *   3. nothing usable → `'none'`, and the caller must show the URL so the user can
 *      select it by hand instead of pretending the copy worked.
 *
 * `resolveCopyStrategy` is pure, so the whole decision table is unit-tested without
 * a DOM; `copyText` only does the DOM work.
 */

export type CopyStrategy = 'clipboard-api' | 'exec-command' | 'none';

export type CopyEnvironment = {
  /** `window.isSecureContext` — false on any http origin that is not localhost. */
  isSecureContext: boolean;
  /** `typeof navigator.clipboard?.writeText === 'function'`. */
  hasClipboardApi: boolean;
  /** `typeof document.execCommand === 'function'` and a document exists. */
  hasExecCommand: boolean;
};

/** Pure decision table — the only place that decides which copy path runs. */
export function resolveCopyStrategy(env: CopyEnvironment): CopyStrategy {
  if (env.isSecureContext && env.hasClipboardApi) return 'clipboard-api';
  if (env.hasExecCommand) return 'exec-command';
  return 'none';
}

/** Read the environment this page actually runs in. */
export function readCopyEnvironment(): CopyEnvironment {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { isSecureContext: false, hasClipboardApi: false, hasExecCommand: false };
  }
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
  return {
    isSecureContext: window.isSecureContext === true,
    hasClipboardApi: typeof clipboard?.writeText === 'function',
    hasExecCommand: typeof document.execCommand === 'function',
  };
}

/**
 * Copy `text`, returning the strategy that actually worked (`'none'` on failure).
 *
 * The `execCommand` branch is the one that runs behind a public IP: it needs a
 * selection inside a real form control, so a read-only textarea is appended,
 * selected, copied and removed. `readonly` keeps the mobile keyboard down, and the
 * fixed/transparent placement keeps the layout from jumping.
 */
export async function copyText(
  text: string,
  env: CopyEnvironment = readCopyEnvironment(),
): Promise<CopyStrategy> {
  const strategy = resolveCopyStrategy(env);

  if (strategy === 'clipboard-api') {
    try {
      await navigator.clipboard.writeText(text);
      return 'clipboard-api';
    } catch {
      // Permission denied or a document that never got focus: fall through to the
      // legacy path instead of reporting a copy that did not happen.
      return env.hasExecCommand ? copyWithExecCommand(text) : 'none';
    }
  }

  if (strategy === 'exec-command') return copyWithExecCommand(text);
  return 'none';
}

function copyWithExecCommand(text: string): CopyStrategy {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.dataset.clipboardBridge = 'true';
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '0';
  area.style.width = '1px';
  area.style.height = '1px';
  area.style.padding = '0';
  area.style.border = 'none';
  area.style.opacity = '0';
  area.style.pointerEvents = 'none';
  document.body.appendChild(area);

  const selection = document.getSelection();
  const previous =
    selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null;

  let copied = false;
  try {
    area.focus();
    area.select();
    area.setSelectionRange(0, text.length);
    copied = document.execCommand('copy') === true;
  } catch {
    copied = false;
  } finally {
    area.remove();
    if (previous !== null && selection !== null) {
      selection.removeAllRanges();
      selection.addRange(previous);
    }
  }

  return copied ? 'exec-command' : 'none';
}
