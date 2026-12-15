'use client';

import { PlaceholderButton } from '@/components/ui';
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
  onOpenCode: () => void;
};

export default function VersionsPane({ versions, currentVersionId, onOpenCode }: VersionsPaneProps) {
  const ordered = [...versions].sort((left, right) => right.number - left.number);

  return (
    <div className="h-full overflow-y-auto p-4">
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
                className={
                  isCurrent
                    ? 'rounded-2xl border border-[#4F6BFF]/60 bg-[#EBF0FF] p-3'
                    : 'rounded-2xl border border-[#E5E7EB] bg-white p-3'
                }
              >
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-neutral-900">Version {version.number}</span>
                  <span className="rounded-full border border-[#E5E7EB] bg-white px-2 py-0.5 font-mono text-[10px] uppercase text-neutral-500">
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
                <p className="mt-1 text-xs text-neutral-600">{version.label}</p>
                {version.prompt ? (
                  <p className="mt-1 line-clamp-2 text-[11px] text-neutral-400">{version.prompt}</p>
                ) : null}
                <div className="mt-2 flex items-center gap-2">
                  <PlaceholderButton milestone="M3">Restore</PlaceholderButton>
                  <PlaceholderButton milestone="M3">Remix</PlaceholderButton>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
