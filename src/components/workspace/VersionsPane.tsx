'use client';

import { cx } from '@/components/ui';
import type { VersionSummary } from '@/lib/types';

/**
 * Versions tab (blueprint v4.1 §1.2.4).
 *
 * Lists the append-only version chain straight from PostgreSQL. Restore and
 * Remix are visible but inert: they are M3 scope, and the disabled state says so
 * rather than pretending to work.
 */

export type VersionsPaneProps = {
  versions: VersionSummary[];
  currentVersionId: string | null;
  /** Which card-level action is in flight, so the buttons can report it honestly. */
  busy: 'restore' | 'remix' | null;
  onRestore: (version: VersionSummary) => void;
  onRemix: (version: VersionSummary) => void;
  onOpenCode: () => void;
};

/**
 * Version cards follow v4.1 §1.2.3: light blue milestone card
 * (`bg-[#EBF0FF] border-[#4F6BFF]/60`), the `Remix` fork entry and a one-click
 * restore. `Restore` is disabled on the version that is already current — it
 * would only produce an identical N+1 — and every action is append-only
 * server-side, so pressing it can never rewrite history.
 */
export default function VersionsPane({
  versions,
  currentVersionId,
  busy,
  onRestore,
  onRemix,
  onOpenCode,
}: VersionsPaneProps) {
  const ordered = [...versions].sort((left, right) => right.number - left.number);

  return (
    <div className="h-full overflow-y-auto p-4" data-testid="versions-pane">
      <div className="mb-3 flex items-center justify-between">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-neutral-400">
          Version history
        </p>
        <button
          type="button"
          onClick={onOpenCode}
          className="rounded-full border border-[#E5E7EB] px-3 py-1 text-xs text-neutral-600 hover:border-neutral-300"
        >
          Open Code
        </button>
      </div>

      {ordered.length === 0 ? (
        <p className="text-xs text-neutral-400">No versions yet.</p>
      ) : (
        <ol className="space-y-2">
          {ordered.map((version) => {
            const isCurrent = version.id === currentVersionId;
            return (
              <li
                key={version.id}
                data-testid="version-card"
                data-version-number={version.number}
                data-current={isCurrent ? 'true' : 'false'}
                className={cx(
                  'rounded-2xl border border-[#4F6BFF]/60 bg-[#EBF0FF] p-3',
                  isCurrent && 'ring-1 ring-[#4F6BFF]',
                )}
              >
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-neutral-900">
                    Version {version.number}
                  </span>
                  <span className="rounded-full border border-[#4F6BFF]/40 bg-white px-2 py-0.5 font-mono text-[10px] uppercase text-[#4F6BFF]">
                    {version.source}
                  </span>
                  {isCurrent ? (
                    <span className="rounded-full bg-[#4F6BFF] px-2 py-0.5 text-[10px] font-semibold text-white">
                      current
                    </span>
                  ) : null}
                  <span className="ml-auto font-mono text-[10px] text-neutral-400">
                    {new Date(version.createdAt).toLocaleString()}
                  </span>
                </div>
                <p className="mt-1 text-xs text-neutral-700">{version.label}</p>
                {version.prompt ? (
                  <p className="mt-1 line-clamp-2 text-[11px] text-neutral-500">{version.prompt}</p>
                ) : null}
                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onRestore(version)}
                    disabled={isCurrent || busy !== null}
                    data-testid="version-restore"
                    title={
                      isCurrent
                        ? 'This version is already current'
                        : `Append a copy of Version ${version.number} as a new version`
                    }
                    className="rounded-full border border-[#4F6BFF]/50 bg-white px-3 py-1 text-xs font-medium text-[#4F6BFF] hover:border-[#4F6BFF] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {busy === 'restore' ? 'Restoring…' : '↺ Restore'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemix(version)}
                    disabled={busy !== null}
                    data-testid="version-remix"
                    title={`Fork Version ${version.number} into a new project with a clean conversation`}
                    className="rounded-full border border-[#E5E7EB] bg-white px-3 py-1 text-xs font-medium text-neutral-700 hover:border-neutral-400 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {busy === 'remix' ? 'Remixing…' : '⑂ Remix'}
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
