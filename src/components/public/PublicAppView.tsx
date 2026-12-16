'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createBridgeToken,
  guardBridgeMessage,
  type DbRequest,
} from '@/lib/preview/bridge-guard';
import { dbResponse, runDbRequest } from '@/lib/preview/db-bridge';
import { buildSrcDoc, PREVIEW_SANDBOX } from '@/lib/preview/srcdoc';
import {
  applyStorageMessage,
  readPublicStorageSeed,
  writePublicStorageSeed,
} from '@/lib/public/storage';

/**
 * Stage 1.5 §S15-06 & §S15-08 — the public app view: a 40px strip and a
 * full-screen sandboxed frame.
 *
 * Everything the sandbox gets comes from the server-rendered LIVE version
 * snapshot passed in as `files`; this component makes zero network requests on
 * mount and never mounts any workspace API. The only interactive network action
 * is the explicit user-clicked `Remix in Workbench` button, which posts to the
 * dedicated public endpoint `/api/public/publications/[slug]/remix`.
 *
 * Data (tier 1, §T1-D6): the published app may use `window.atomsDb`, which posts
 * `db.request` to this page instead of calling an API (the frame keeps
 * `connect-src 'none'`, §T1-D1). This view is the parent that answers it — and
 * the only endpoint it may name is the public data API of the slug it is showing,
 * pinned to `scope = 'public'` (§T1-D3), so an anonymous visitor can never reach
 * the author's `preview` rows.
 *
 * Sandbox + CSP are the ones the workspace preview already uses
 * (`buildSrcDoc` → strict meta CSP as the first `<head>` child, `connect-src
 * 'none'`; `sandbox="allow-scripts allow-forms allow-modals"` — deliberately with
 * no same-origin allowance, so the frame runs on an opaque origin and the Bridge,
 * not the real Storage API, serves the app).
 *
 * Storage: the Bridge's `storage` messages are persisted under
 * `atoms_public_storage:<slug>` through `@/lib/public/storage`, which can only
 * build that one namespace. The author's workspace bucket is not reachable from
 * here — see that module's header for why it is structural rather than a check.
 *
 * The document is built in an effect (not during render) because each mount mints
 * a fresh random bridge token; rendering it on the server would produce a token
 * the hydrating client then changes under React's feet.
 */

export type PublicAppViewProps = {
  slug: string;
  title: string;
  versionNumber: number;
  files: Record<string, string>;
};

type BuiltDoc = { srcDoc: string; token: string };

export default function PublicAppView({ slug, title, versionNumber, files }: PublicAppViewProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [doc, setDoc] = useState<BuiltDoc | null>(null);
  const [remixing, setRemixing] = useState(false);
  const [remixError, setRemixError] = useState<string | null>(null);

  useEffect(() => {
    const token = createBridgeToken();
    const built = buildSrcDoc({
      projectId: slug,
      files,
      bridgeToken: token,
      storageSeed: readPublicStorageSeed(window.localStorage, slug),
    });
    setDoc({ srcDoc: built.srcDoc, token });
  }, [slug, files]);

  useEffect(() => {
    if (!doc) return;

    /**
     * §T1-D3 / §T1-D6: the only data endpoint this page may call. The base path
     * is built from the slug this page was rendered for, and the relay refuses
     * any answer that does not come back carrying `scope: 'public'`.
     */
    const answerDbRequest = async (request: DbRequest, token: string) => {
      const frameWindow = iframeRef.current?.contentWindow ?? null;
      const outcome = await runDbRequest(
        { apiBasePath: `/api/public/publications/${encodeURIComponent(slug)}`, scope: 'public' },
        request,
      );
      if (!frameWindow) return;
      frameWindow.postMessage(
        dbResponse({ token, projectId: slug, requestId: request.requestId, outcome }),
        '*',
      );
    };

    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current;
      const result = guardBridgeMessage({
        expectedToken: doc.token,
        expectedProjectId: slug,
        iframeWindow: frame ? frame.contentWindow : null,
        event: { source: event.source, origin: event.origin, data: event.data },
      });
      if (!result.ok) return;

      if (result.message.type === 'db.request') {
        // §T1-D1: the sandbox has no network path, so this page is the only
        // thing that may run the query — with its own credentials and its own
        // pinned scope, never with anything the frame chooses.
        void answerDbRequest(result.message, doc.token);
        return;
      }

      if (result.message.type === 'storage') {
        // Read-modify-write through the public namespace only. A failed write
        // (quota, private mode) is silently tolerated: the app keeps working,
        // it just does not survive the reload.
        writePublicStorageSeed(
          window.localStorage,
          slug,
          applyStorageMessage(readPublicStorageSeed(window.localStorage, slug), result.message),
        );
      }
      // console / error / unhandledrejection / selection / ready / loaded are the
      // authoring workspace's business. The public page renders no console, no
      // issue report and no element picker, so they are dropped.
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [doc, slug]);

  const handleRemix = useCallback(async () => {
    if (remixing) return;
    setRemixing(true);
    setRemixError(null);
    try {
      const res = await fetch(`/api/public/publications/${encodeURIComponent(slug)}/remix`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const payload = (await res.json().catch(() => null)) as {
        redirectUrl?: unknown;
        error?: { message?: unknown };
      } | null;
      if (!res.ok) {
        const message =
          typeof payload?.error?.message === 'string'
            ? payload.error.message
            : `Remix failed (${res.status})`;
        setRemixError(message);
        setRemixing(false);
        return;
      }
      if (typeof payload?.redirectUrl === 'string' && payload.redirectUrl.startsWith('/?p=')) {
        window.location.assign(payload.redirectUrl);
        return;
      }
      setRemixError('Unexpected remix response from server.');
      setRemixing(false);
    } catch (err) {
      setRemixError(err instanceof Error ? err.message : 'Network error while remixing.');
      setRemixing(false);
    }
  }, [remixing, slug]);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-white">
      <header
        data-testid="public-topbar"
        className="flex h-10 shrink-0 items-center gap-2 border-b border-[#E5E7EB] bg-[#F7F7F5] px-3"
      >
        <span
          data-testid="public-title"
          className="min-w-0 truncate text-[13px] font-medium text-neutral-900"
          title={title}
        >
          {title}
        </span>
        <span
          data-testid="public-version"
          className="shrink-0 rounded-full border border-[#E5E7EB] bg-white px-2 py-0.5 font-mono text-[10px] text-neutral-500"
        >
          v{versionNumber}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-2.5">
          {remixError ? (
            <span
              role="alert"
              data-testid="public-remix-error"
              className="max-w-[18rem] truncate text-[11px] text-red-600"
              title={remixError}
            >
              {remixError}
            </span>
          ) : null}
          <span className="hidden text-[11px] text-neutral-400 sm:inline">
            Built with Atoms Demo
          </span>
          <button
            type="button"
            onClick={() => {
              void handleRemix();
            }}
            disabled={remixing}
            data-testid="public-remix-button"
            className="shrink-0 rounded-full bg-[#4F6BFF] px-3 py-1 text-[11px] font-medium text-white transition hover:bg-[#3D59F0] disabled:opacity-50"
          >
            {remixing ? 'Remixing…' : 'Remix in Workbench'}
          </button>
        </div>
      </header>

      <main className="min-h-0 flex-1">
        {doc ? (
          <iframe
            ref={iframeRef}
            title={title}
            data-testid="public-frame"
            sandbox={PREVIEW_SANDBOX}
            srcDoc={doc.srcDoc}
            className="h-full w-full border-0 bg-white"
          />
        ) : (
          <div
            data-testid="public-mounting"
            className="flex h-full items-center justify-center text-xs text-neutral-400"
          >
            loading…
          </div>
        )}
      </main>
    </div>
  );
}
