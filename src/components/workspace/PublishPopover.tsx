'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { cx } from '@/components/ui';
import * as api from '@/lib/client/api';
import { copyText, type CopyStrategy } from '@/lib/client/clipboard';
import {
  copyFeedback,
  defaultVersionNumber,
  isolationNotice,
  primaryActionHint,
  primaryActionLabel,
  publicUrlFor,
  publishButtonLabel,
  publishPhase,
  versionChoices,
} from '@/lib/publish/view';
import type { PublicationSummary, VersionSummary } from '@/lib/types';

/**
 * Workbench top-bar publish control (§S15-07).
 *
 * Two states on the button, exactly as the contract freezes them: electric-blue
 * `Publish` while nothing is live (or the link is offline), and a green dot with
 * `Live · vN` once it is. The panel behind it is the only place the public URL
 * appears, and it is the only place that can move or drop that URL.
 *
 * The copy button is the part that needed the most care: the demo is served over a
 * plain-HTTP origin, where `navigator.clipboard` does not exist, so it goes through
 * `src/lib/client/clipboard.ts` and reports which strategy actually ran in
 * `data-copy-strategy` — a claim the browser probe checks against the real
 * clipboard rather than against our own optimism.
 *
 * Publishing is deliberately *not* wired to the draft: the picker decides which
 * version goes live, the notice says where the draft stays, and nothing here writes
 * project state locally — every mutation replaces `publication` with the row the
 * server returned.
 */

type PublishPopoverProps = {
  projectId: string;
  versions: VersionSummary[];
  /** The version the workbench is currently showing (the "draft"), if any. */
  draftVersionNumber: number | null;
  publication: PublicationSummary | null;
  /** A run is streaming: the draft is still moving, so publishing waits for it. */
  disabled?: boolean;
  onPublicationChange: (publication: PublicationSummary) => void;
};

type Busy = 'publish' | 'unpublish' | null;

export default function PublishPopover({
  projectId,
  versions,
  draftVersionNumber,
  publication,
  disabled = false,
  onPublicationChange,
}: PublishPopoverProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [selectedNumber, setSelectedNumber] = useState<number | null>(null);
  const [origin, setOrigin] = useState('');
  const [copyState, setCopyState] = useState<CopyStrategy | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const phase = publishPhase(publication);
  const buttonLabel = publishButtonLabel(publication);
  const choices = useMemo(() => versionChoices(versions, publication), [versions, publication]);
  const publicUrl = publicUrlFor(origin, publication === null ? null : publication.slug);

  /** The origin is client-only: reading `window` during render would break hydration. */
  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  /** Open (or re-target) the picker on the version that makes sense right now. */
  useEffect(() => {
    if (!open) return;
    setSelectedNumber((current) => {
      if (current !== null && choices.some((choice) => choice.number === current)) return current;
      return defaultVersionNumber(choices, publication);
    });
  }, [open, choices, publication]);

  /** Close on an outside click or Escape, like every other popover in the app. */
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  /** Drop the "Copied" label after a moment; nothing else depends on it. */
  useEffect(() => {
    if (copyState === null) return;
    const timer = window.setTimeout(() => setCopyState(null), 4000);
    copyTimerRef.current = timer;
    return () => window.clearTimeout(timer);
  }, [copyState]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const toggle = useCallback(() => {
    setErrorText(null);
    setCopyState(null);
    setOpen((value) => !value);
  }, []);

  const runPublish = useCallback(
    async (versionNumber: number) => {
      const choice = choices.find((entry) => entry.number === versionNumber);
      if (!choice || busy !== null) return;
      setBusy('publish');
      setErrorText(null);
      try {
        // The id, not the number, is what the API takes: versions are addressed by
        // id so a stale number can never point the live link at the wrong snapshot.
        const response = await api.publishProject(projectId, choice.id);
        onPublicationChange(response.publication);
        setSelectedNumber(response.publication.liveVersionNumber);
        setCopyState(null);
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(null);
      }
    },
    [busy, choices, onPublicationChange, projectId],
  );

  const runUnpublish = useCallback(async () => {
    if (busy !== null) return;
    setBusy('unpublish');
    setErrorText(null);
    try {
      const response = await api.unpublishProject(projectId);
      onPublicationChange(response.publication);
      setCopyState(null);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [busy, onPublicationChange, projectId]);

  const runCopy = useCallback(async () => {
    if (publicUrl === null) return;
    // No await trap for the caller: whatever the strategy, the label reports it.
    const strategy = await copyText(publicUrl);
    setCopyState(strategy);
  }, [publicUrl]);

  const primaryLabel = primaryActionLabel(publication);
  const notice = isolationNotice(publication, draftVersionNumber);
  const hint = primaryActionHint(publication, selectedNumber);
  const controlsDisabled = disabled || busy !== null || choices.length === 0;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={toggle}
        disabled={disabled}
        data-testid="publish-button"
        data-phase={phase}
        data-live-version={publication !== null && publication.isActive ? publication.liveVersionNumber : ''}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={disabled ? 'Publish waits until the current run finishes' : 'Publish settings'}
        className={cx(
          'flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition',
          phase === 'live'
            ? 'border border-[#CFEBD8] bg-[#EDF9F1] text-[#1F7A3D] hover:border-[#A9DCBC]'
            : 'bg-[#4F6BFF] text-white shadow-[0_4px_14px_-6px_rgba(79,107,255,0.9)] hover:bg-[#3D59F0]',
          disabled && 'cursor-not-allowed opacity-40',
        )}
      >
        {phase === 'live' ? (
          <span
            data-testid="publish-live-dot"
            className="h-1.5 w-1.5 rounded-full bg-[#1F9D55]"
            aria-hidden="true"
          />
        ) : null}
        {buttonLabel}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="Publish"
          data-testid="publish-popover"
          data-phase={phase}
          className="absolute right-0 top-full z-50 mt-2 w-[22rem] rounded-xl border border-[#E5E7EB] bg-white p-3 text-xs text-neutral-700 shadow-xl"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
              Public link
            </span>
            <span
              data-testid="publish-phase"
              className={cx(
                'rounded-full px-2 py-0.5 text-[10px] font-medium',
                phase === 'live'
                  ? 'bg-[#EDF9F1] text-[#1F7A3D]'
                  : phase === 'offline'
                    ? 'bg-[#FDF1E7] text-[#9A5B12]'
                    : 'bg-[#EEF1F6] text-neutral-500',
              )}
            >
              {phase === 'live' ? 'Live' : phase === 'offline' ? 'Offline' : 'Not published'}
            </span>
          </div>

          <p data-testid="publish-isolation" className="mt-2 leading-relaxed text-neutral-600">
            {notice}
          </p>

          <label className="mt-3 flex items-center gap-2">
            <span className="text-[11px] font-medium text-neutral-500">Version</span>
            <select
              id="publish-version-select"
              name="publish-version-select"
              data-testid="publish-version-select"
              aria-label="Version to publish"
              value={selectedNumber === null ? '' : String(selectedNumber)}
              onChange={(event) => {
                setSelectedNumber(Number(event.target.value));
                setErrorText(null);
              }}
              disabled={controlsDisabled}
              className="flex-1 rounded-full border border-[#E5E7EB] bg-white px-2.5 py-1 text-xs text-neutral-700 disabled:opacity-40"
            >
              {choices.length === 0 ? (
                <option value="">No versions yet</option>
              ) : (
                choices.map((choice) => (
                  <option key={choice.id} value={String(choice.number)}>
                    {choice.label}
                  </option>
                ))
              )}
            </select>
          </label>

          <p data-testid="publish-hint" className="mt-1.5 text-[11px] leading-relaxed text-neutral-500">
            {hint}
          </p>

          {publicUrl !== null ? (
            <div className="mt-2 rounded-lg border border-[#E5E7EB] bg-[#F7F7F5] p-2">
              <code
                data-testid="publish-url"
                className="block break-all font-mono text-[11px] leading-relaxed text-neutral-700"
              >
                {publicUrl}
              </code>
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void runCopy();
                  }}
                  data-testid="publish-copy"
                  data-copy-strategy={copyState ?? ''}
                  className="rounded-full border border-[#E5E7EB] bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-700 hover:border-neutral-300"
                >
                  {copyState === null ? 'Copy link' : copyFeedback(copyState)}
                </button>
                <a
                  href={publicUrl}
                  target="_blank"
                  rel="noreferrer"
                  data-testid="publish-open"
                  className="rounded-full border border-[#E5E7EB] bg-white px-2.5 py-1 text-[11px] font-medium text-[#4F6BFF] hover:border-[#4F6BFF]"
                >
                  Open ↗
                </a>
                {copyState === 'none' ? (
                  <span className="text-[10px] text-[#9A5B12]">
                    Clipboard is blocked here — select the link and press Ctrl+C.
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (selectedNumber === null) return;
                void runPublish(selectedNumber);
              }}
              disabled={controlsDisabled || selectedNumber === null}
              data-testid="publish-primary"
              className="rounded-full bg-[#4F6BFF] px-3 py-1 text-[11px] font-medium text-white disabled:opacity-40"
            >
              {busy === 'publish' ? 'Publishing…' : primaryLabel}
            </button>
            {phase === 'live' ? (
              <button
                type="button"
                onClick={() => {
                  void runUnpublish();
                }}
                disabled={busy !== null || disabled}
                data-testid="publish-unpublish"
                className="rounded-full border border-[#E5E7EB] bg-white px-3 py-1 text-[11px] font-medium text-red-600 hover:border-red-300 disabled:opacity-40"
              >
                {busy === 'unpublish' ? 'Unpublishing…' : 'Unpublish'}
              </button>
            ) : null}
            {disabled ? (
              <span className="text-[10px] text-neutral-400">Waiting for the current run…</span>
            ) : null}
          </div>

          {errorText !== null ? (
            <p
              data-testid="publish-error"
              className="mt-2 whitespace-pre-wrap font-mono text-[10px] text-red-600"
            >
              {errorText}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
