'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chip, cx, Spinner } from '@/components/ui';
import type { RuntimeErrorPayload } from '@/lib/client/run-stream';
import type { BridgeStorageSeed } from '@/lib/preview/bridge';
import {
  createBridgeToken,
  guardBridgeMessage,
  type BridgeMessage,
  type DbRequest,
} from '@/lib/preview/bridge-guard';
import { dbResponse, runDbRequest, type DbBridgeTarget } from '@/lib/preview/db-bridge';
import { buildSrcDoc, PREVIEW_SANDBOX } from '@/lib/preview/srcdoc';

/**
 * Preview pane (blueprint v4.1 §4.3 / §1.2.5).
 *
 * The iframe runs `srcDoc` with `sandbox="allow-scripts allow-forms allow-modals"`
 * — never `allow-same-origin` — under the strict CSP that `buildSrcDoc` injects
 * as the first `<head>` child. Every render mints a fresh random bridge token and
 * every inbound message must pass source + origin + schema + token checks before
 * anything is displayed (see `guardBridgeMessage`).
 *
 * Data (§T1-D1): the frame has `connect-src 'none'`, so the app cannot call an
 * API itself. `window.atomsDb` posts `db.request` here instead, and this pane —
 * not the sandbox — turns it into a real call on the workspace data API pinned
 * to `scope = 'preview'` (§T1-D3), then posts back `db.response`.
 */

type LogEntry = {
  id: number;
  kind: 'console' | 'error';
  level: string;
  text: string;
  stack?: string;
  /** Bridge payload kept verbatim: the Resolve run needs the real fields. */
  raw?: RuntimeErrorPayload;
  at: number;
};

type RejectEntry = {
  id: number;
  reason: string;
  detail: string;
  at: number;
};

type BuiltDoc = {
  srcDoc: string;
  token: string;
  warnings: string[];
  inlined: string[];
};

const STORAGE_PREFIX = 'atoms_preview_storage:';
const MAX_LOG_ENTRIES = 200;

function readStorageSeed(projectId: string): BridgeStorageSeed {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${projectId}`);
    if (!raw) return { local: {}, session: {} };
    const parsed = JSON.parse(raw) as Partial<BridgeStorageSeed>;
    return { local: parsed.local ?? {}, session: parsed.session ?? {} };
  } catch {
    return { local: {}, session: {} };
  }
}

function writeStorageSeed(projectId: string, seed: BridgeStorageSeed): void {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${projectId}`, JSON.stringify(seed));
  } catch {
    /* quota or privacy mode: the preview keeps working, it just won't persist */
  }
}

/** Issue Report → Resolve wiring state, owned by the workspace shell. */
export type ResolveState =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'failed'; message: string }
  | { kind: 'blocked'; message: string };

export type PreviewPaneProps = {
  projectId: string;
  files: Record<string, string>;
  onFileOpen: (path: string) => void;
  /** Present once the shell has been asked to resolve something. */
  resolveState?: ResolveState;
  onResolve?: (error: RuntimeErrorPayload) => void;
  /** M4 §2 P1.5: one picked element, lifted to the shell as a chip. */
  onElementSelected?: (element: {
    selector: string;
    tagName: string;
    textContent: string;
    outerHTML: string;
  }) => void;
  onSelectionCleared?: () => void;
  /**
   * QA P1#6 / P0#4: tells the shell whether the preview is currently showing an
   * unresolved runtime error, so the composer can point at the Issue Report.
   */
  onErrorStateChange?: (active: boolean) => void;
};

export default function PreviewPane({
  projectId,
  files,
  onFileOpen,
  resolveState = { kind: 'idle' },
  onResolve,
  onElementSelected,
  onSelectionCleared,
  onErrorStateChange,
}: PreviewPaneProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const logIdRef = useRef(0);
  const [mounted, setMounted] = useState(false);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [doc, setDoc] = useState<BuiltDoc | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [rejects, setRejects] = useState<RejectEntry[]>([]);
  const [accepted, setAccepted] = useState(0);
  const [ready, setReady] = useState(false);
  const [showConsole, setShowConsole] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [selectMode, setSelectMode] = useState(false);
  /**
   * §T1-D3: the one domain this pane may touch. It is derived from the mounted
   * project, never from anything the sandbox sends, so a `db.request` can only
   * ever reach the preview rows of THIS project.
   */
  const dbTarget = useMemo<DbBridgeTarget>(
    () => ({ apiBasePath: `/api/projects/${encodeURIComponent(projectId)}`, scope: 'preview' }),
    [projectId],
  );
  // Kept in a ref: `renderPreview` must not be re-created when the parent passes
  // a new arrow function, or the preview would rebuild on every render.
  const clearSelectionRef = useRef(onSelectionCleared);
  useEffect(() => {
    clearSelectionRef.current = onSelectionCleared;
  }, [onSelectionCleared]);

  useEffect(() => {
    setMounted(true);
  }, []);

  /** Turns Select Element mode on/off inside the sandboxed frame. */
  const setSelectModeInFrame = useCallback(
    (on: boolean) => {
      setSelectMode(on);
      const frame = iframeRef.current;
      if (!frame || !doc) return;
      frame.contentWindow?.postMessage({ type: 'atoms.select', token: doc.token, enabled: on }, '*');
    },
    [doc],
  );

  const renderPreview = useCallback(() => {
    const token = createBridgeToken();
    const built = buildSrcDoc({
      projectId,
      files,
      bridgeToken: token,
      storageSeed: readStorageSeed(projectId),
    });
    setDoc({ srcDoc: built.srcDoc, token, warnings: built.warnings, inlined: built.inlined });
    setLogs([]);
    setRejects([]);
    setAccepted(0);
    setReady(false);
    // A reload replaces the frame: selection mode cannot survive it.
    setSelectMode(false);
    clearSelectionRef.current?.();
  }, [projectId, files]);

  useEffect(() => {
    if (mounted) renderPreview();
  }, [mounted, renderPreview, nonce]);

  /**
   * The parent half of `window.atomsDb` (§T1-D1): a request that already passed
   * source + origin + Zod + token is relayed to the workspace data API and the
   * outcome is posted back to the frame that asked. The reply carries the token
   * and project id the frame checks, so a reply that arrives after a reload is
   * ignored by the new frame instead of being acted on.
   */
  const answerDbRequest = useCallback(
    async (request: DbRequest, token: string) => {
      const frameWindow = iframeRef.current?.contentWindow ?? null;
      const outcome = await runDbRequest(dbTarget, request);
      if (!frameWindow) return;
      frameWindow.postMessage(
        dbResponse({ token, projectId, requestId: request.requestId, outcome }),
        '*',
      );
    },
    [dbTarget, projectId],
  );

  const pushLog = useCallback((entry: Omit<LogEntry, 'id' | 'at'>) => {
    logIdRef.current += 1;
    const id = logIdRef.current;
    setLogs((previous) => {
      const next = [...previous, { ...entry, id, at: Date.now() }];
      return next.length > MAX_LOG_ENTRIES ? next.slice(next.length - MAX_LOG_ENTRIES) : next;
    });
  }, []);

  const applyStorage = useCallback(
    (message: Extract<BridgeMessage, { type: 'storage' }>) => {
      const seed = readStorageSeed(projectId);
      const bucket = message.kind === 'localStorage' ? seed.local : seed.session;
      if (message.op === 'set' && message.key !== undefined) {
        bucket[message.key] = message.value ?? '';
      } else if (message.op === 'remove' && message.key !== undefined) {
        delete bucket[message.key];
      } else if (message.op === 'clear') {
        for (const key of Object.keys(bucket)) delete bucket[key];
      }
      writeStorageSeed(projectId, seed);
    },
    [projectId],
  );

  const handleMessage = useCallback(
    (message: BridgeMessage) => {
      switch (message.type) {
        case 'ready':
        case 'loaded':
          setReady(true);
          break;
        case 'console':
          pushLog({ kind: 'console', level: message.level, text: message.args.join(' ') });
          break;
        case 'error':
          pushLog({
            kind: 'error',
            level: 'error',
            text: `${message.message}${message.source ? ` (${message.source}:${message.line}:${message.column})` : ''}`,
            stack: message.stack || undefined,
            raw: {
              message: message.message,
              source: message.source || undefined,
              line: message.line || undefined,
              column: message.column || undefined,
              stack: message.stack || undefined,
            },
          });
          break;
        case 'unhandledrejection':
          pushLog({
            kind: 'error',
            level: 'error',
            text: `Unhandled rejection: ${message.message}`,
            stack: message.stack || undefined,
            raw: { message: message.message, stack: message.stack || undefined },
          });
          break;
        case 'storage':
          applyStorage(message);
          break;
        case 'selection':
          setSelectMode(false);
          onElementSelected?.({
            selector: message.selector,
            tagName: message.tagName,
            textContent: message.textContent,
            outerHTML: message.outerHTML,
          });
          break;
        case 'selection-mode':
          setSelectMode(message.enabled);
          if (!message.enabled) onSelectionCleared?.();
          break;
        default:
          break;
      }
    },
    [applyStorage, onElementSelected, onSelectionCleared, pushLog],
  );

  useEffect(() => {
    if (!doc) return;

    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current;
      const looksLikeBridgeTraffic =
        typeof event.data === 'object' &&
        event.data !== null &&
        ('type' in (event.data as Record<string, unknown>) ||
          'token' in (event.data as Record<string, unknown>));

      const result = guardBridgeMessage({
        expectedToken: doc.token,
        expectedProjectId: projectId,
        iframeWindow: frame ? frame.contentWindow : null,
        event: { source: event.source, origin: event.origin, data: event.data },
      });

      if (!result.ok) {
        if (looksLikeBridgeTraffic) {
          logIdRef.current += 1;
          const id = logIdRef.current;
          setRejects((previous) => [
            ...previous.slice(-49),
            { id, reason: result.reason, detail: result.detail, at: Date.now() },
          ]);
        }
        return;
      }

      setAccepted((count) => count + 1);

      // A `db.request` is not a display event: it is a relay instruction. It is
      // answered through `answerDbRequest`, never shown in the console panel.
      if (result.message.type === 'db.request') {
        void answerDbRequest(result.message, doc.token);
        return;
      }

      handleMessage(result.message);
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [answerDbRequest, doc, handleMessage, projectId]);

  const errorCount = logs.filter((entry) => entry.kind === 'error').length;
  const firstError = logs.find((entry) => entry.kind === 'error') ?? null;
  const rejectCount = rejects.length;
  const bridgeTotal = accepted + rejectCount;
  const errorActive = firstError !== null;

  // Lift "is there an open runtime error" to the shell. The composer needs it to
  // point at the Issue Report instead of showing generic follow-ups.
  const errorStateRef = useRef(onErrorStateChange);
  useEffect(() => {
    errorStateRef.current = onErrorStateChange;
  }, [onErrorStateChange]);
  useEffect(() => {
    errorStateRef.current?.(errorActive);
  }, [errorActive]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#E5E7EB] px-3 py-2">
        <div className="flex rounded-full border border-[#E5E7EB] bg-white p-0.5">
          <button
            type="button"
            onClick={() => setDevice('desktop')}
            className={cx(
              'rounded-full px-2.5 py-1 text-xs',
              device === 'desktop' ? 'bg-[#EBF0FF] text-[#4F6BFF]' : 'text-neutral-500',
            )}
          >
            Desktop
          </button>
          <button
            type="button"
            onClick={() => setDevice('mobile')}
            className={cx(
              'rounded-full px-2.5 py-1 text-xs',
              device === 'mobile' ? 'bg-[#EBF0FF] text-[#4F6BFF]' : 'text-neutral-500',
            )}
          >
            Mobile
          </button>
        </div>

        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-full border border-[#E5E7EB] bg-[#F7F7F5] px-3 py-1">
          <button
            type="button"
            onClick={() => setNonce((value) => value + 1)}
            className="text-xs text-neutral-500 hover:text-neutral-900"
            title="Reload preview (new bridge token)"
          >
            ↻
          </button>
          <span className="text-xs text-neutral-400">⌂</span>
          <span className="truncate font-mono text-[11px] text-neutral-500">/ index.html</span>
          <span
            className={cx(
              'ml-auto shrink-0 font-mono text-[10px]',
              ready ? 'text-emerald-600' : 'text-neutral-400',
            )}
          >
            {ready ? 'preview ready' : 'loading…'}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setShowConsole((value) => !value)}
          className={cx(
            'relative rounded-full border px-3 py-1 text-xs',
            showConsole
              ? 'border-[#4F6BFF] bg-[#EBF0FF] text-[#4F6BFF]'
              : 'border-[#E5E7EB] bg-white text-neutral-600',
          )}
        >
          Console
          {errorCount > 0 ? (
            <span className="ml-1 rounded-full bg-red-500 px-1.5 py-0.5 text-[10px] font-semibold text-white">
              {errorCount}
            </span>
          ) : null}
        </button>
      </div>

      <div className="relative flex-1 overflow-hidden bg-[#F5F4F0] p-3">
        <div
          className={cx(
            'mx-auto h-full',
            device === 'mobile' ? 'w-[390px] max-w-full' : 'w-full',
          )}
        >
          {mounted && doc ? (
            <iframe
              ref={iframeRef}
              title="Preview"
              sandbox={PREVIEW_SANDBOX}
              srcDoc={doc.srcDoc}
              data-testid="preview-frame"
              className="h-full w-full rounded-xl border border-[#E5E7EB] bg-white shadow-sm"
            />
          ) : (
            <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-[#E5E7EB] text-xs text-neutral-400">
              mounting preview…
            </div>
          )}
        </div>

        {firstError ? (
          <IssueReportCard error={firstError} resolveState={resolveState} onResolve={onResolve} />
        ) : null}

        {/* QA P1#6: the Issue Report card owns the bottom-left; the floating
            Select-element button used to sit dead-centre and collide with it on a
            1280x720 window. While an error is open the report is the only thing
            that matters, so the toggle steps aside entirely. */}
        {firstError ? null : (
          <div className="pointer-events-none absolute bottom-4 right-4">
            <button
              type="button"
              onClick={() => setSelectModeInFrame(!selectMode)}
              data-testid="select-element-toggle"
              title={selectMode ? 'Exit Select Element mode' : 'Pick one element to edit'}
              className={cx(
                'pointer-events-auto flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-medium shadow-lg transition',
                selectMode
                  ? 'border-[#4F6BFF] bg-[#4F6BFF] text-white'
                  : 'border-[#E5E7EB] bg-white/95 text-neutral-700 backdrop-blur',
              )}
            >
              {selectMode ? (
                <>
                  <span>Click to select an element</span>
                  <span className="text-white/60">·</span>
                  <span className="underline decoration-white/50 underline-offset-2">Exit</span>
                </>
              ) : (
                <>
                  <span className="flex h-3.5 w-3.5 items-center justify-center rounded-sm border border-current text-[9px]">
                    +
                  </span>
                  <span>Select element</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {showConsole ? (
        <div
          className="max-h-56 overflow-y-auto border-t border-[#E5E7EB] bg-white px-3 py-2"
          data-testid="console-panel"
        >
          <div className="mb-1 flex items-center justify-between text-[11px] text-neutral-500">
            <span className="font-semibold uppercase tracking-wide">Console</span>
            <span className="font-mono">
              bridge {accepted} accepted / {rejectCount} rejected
            </span>
            <button type="button" onClick={() => setLogs([])} className="text-neutral-400 hover:text-neutral-900">
              clear
            </button>
          </div>

          {doc?.warnings.length ? (
            <ul className="mb-1 space-y-0.5">
              {doc.warnings.map((warning) => (
                <li key={warning} className="font-mono text-[11px] text-amber-600">
                  atom: {warning}
                </li>
              ))}
            </ul>
          ) : null}

          {rejects.map((reject) => (
            <p key={reject.id} className="font-mono text-[11px] text-red-500">
              bridge reject [{reject.reason}] {reject.detail}
            </p>
          ))}

          {logs.length === 0 ? (
            <p className="font-mono text-[11px] text-neutral-400">(no console output)</p>
          ) : (
            logs.map((entry) => (
              <p
                key={entry.id}
                className={cx(
                  'whitespace-pre-wrap break-words font-mono text-[11px]',
                  entry.kind === 'error'
                    ? 'text-red-600'
                    : entry.level === 'warn'
                      ? 'text-amber-600'
                      : 'text-neutral-600',
                )}
              >
                {entry.kind === 'error' ? '✕ ' : `› [${entry.level}] `}
                {entry.text}
              </p>
            ))
          )}

          {bridgeTotal === 0 ? (
            <p className="mt-1 font-mono text-[11px] text-neutral-400">
              waiting for the runtime bridge handshake…
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function IssueReportCard({
  error,
  resolveState,
  onResolve,
}: {
  error: LogEntry;
  resolveState: ResolveState;
  onResolve?: (error: RuntimeErrorPayload) => void;
}) {
  const canResolve = Boolean(
    error.raw && onResolve && resolveState.kind !== 'running' && resolveState.kind !== 'blocked',
  );

  return (
    <div
      className="absolute bottom-4 left-4 w-[min(30rem,calc(100%-2rem))] rounded-2xl border border-red-200 bg-white/95 p-3 shadow-lg backdrop-blur"
      data-testid="issue-report"
    >
      <div className="mb-1 flex items-center gap-2">
        <span className="h-2 w-2 rounded-full bg-red-500" />
        <p className="text-xs font-semibold text-neutral-900">Issue Report</p>
        <span className="ml-auto font-mono text-[10px] text-neutral-400">
          {new Date(error.at).toLocaleTimeString()}
        </span>
      </div>
      <p
        className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] text-red-700"
        data-testid="issue-report-message"
      >
        {error.text}
      </p>
      {error.stack ? (
        <details className="mt-1" data-testid="issue-report-stack">
          <summary className="cursor-pointer text-[11px] text-neutral-500">stack trace</summary>
          <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-words font-mono text-[10px] text-neutral-500">
            {error.stack}
          </pre>
        </details>
      ) : null}

      {resolveState.kind === 'blocked' ? (
        <div
          className="mt-2 rounded-xl border border-amber-300 bg-amber-50 p-2"
          data-testid="issue-resolve-blocked"
        >
          <p className="text-[11px] font-semibold text-amber-800">Resolve is paused for this error.</p>
          <p className="mt-1 text-[11px] text-amber-700">
            Please describe the intended fix manually in the composer — this error has already failed
            to resolve twice, so the server stops accepting one-click retries for it.
          </p>
          <p className="mt-1 font-mono text-[10px] text-amber-700">{resolveState.message}</p>
        </div>
      ) : null}

      {resolveState.kind === 'failed' ? (
        <div
          className="mt-2 rounded-xl border border-red-200 bg-red-50 p-2"
          data-testid="issue-resolve-failed"
        >
          <p className="text-[11px] font-semibold text-red-800">The resolve run failed.</p>
          <p className="mt-1 break-words font-mono text-[10px] text-red-700">{resolveState.message}</p>
        </div>
      ) : null}

      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            if (error.raw) onResolve?.(error.raw);
          }}
          disabled={!canResolve}
          data-testid="issue-resolve"
          className="flex items-center gap-1.5 rounded-full bg-[#4F6BFF] px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-[#3B57E8] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {resolveState.kind === 'running' ? <Spinner className="h-3 w-3" /> : null}
          {resolveState.kind === 'running' ? 'Resolving…' : 'Resolve'}
        </button>
        <span className="rounded-full border border-[#E5E7EB] bg-[#F7F7F5] px-2 py-0.5 text-[10px] text-neutral-500">
          captured from preview runtime
        </span>
      </div>
    </div>
  );
}
