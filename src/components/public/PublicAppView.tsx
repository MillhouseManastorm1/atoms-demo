'use client';

import { useEffect, useRef, useState } from 'react';
import { createBridgeToken, guardBridgeMessage } from '@/lib/preview/bridge-guard';
import { buildSrcDoc, PREVIEW_SANDBOX } from '@/lib/preview/srcdoc';
import {
  applyStorageMessage,
  readPublicStorageSeed,
  writePublicStorageSeed,
} from '@/lib/public/storage';

/**
 * Stage 1.5 §S15-06 — the public app view: a 40px strip and a full-screen
 * sandboxed frame. That is the whole page, on purpose.
 *
 * Everything the sandbox gets comes from the server-rendered LIVE version
 * snapshot passed in as `files`; this component never fetches anything, so there
 * is no workspace API to mount (and no cookie to spend).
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

    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current;
      const result = guardBridgeMessage({
        expectedToken: doc.token,
        expectedProjectId: slug,
        iframeWindow: frame ? frame.contentWindow : null,
        event: { source: event.source, origin: event.origin, data: event.data },
      });
      if (!result.ok) return;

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
        <span className="ml-auto shrink-0 text-[11px] text-neutral-400">Built with Atoms Demo</span>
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
