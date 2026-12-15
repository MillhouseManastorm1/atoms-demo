'use client';

import type { ReactNode } from 'react';

/** Small shared UI atoms — no component library, per §2.1. */

export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      role="status"
      aria-label="working"
      className={cx(
        'inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-[#4F6BFF] border-t-transparent',
        className,
      )}
    />
  );
}

export function Chip({
  children,
  onClick,
  title,
  active,
}: {
  children: ReactNode;
  onClick?: () => void;
  title?: string;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={cx(
        'rounded-full border px-3 py-1 text-xs transition',
        active
          ? 'border-[#4F6BFF] bg-[#EBF0FF] text-[#4F6BFF]'
          : 'border-[#E5E7EB] bg-white text-neutral-600 hover:border-neutral-300 hover:text-neutral-900',
      )}
    >
      {children}
    </button>
  );
}

export function PlaceholderButton({
  children,
  milestone,
  title,
}: {
  children: ReactNode;
  milestone: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      disabled
      aria-disabled="true"
      title={title ?? `Arrives in ${milestone}`}
      className="cursor-not-allowed rounded-full border border-[#E5E7EB] bg-white px-3 py-1 text-xs text-neutral-400"
    >
      {children}
      <span className="ml-1 text-[10px] uppercase tracking-wide text-neutral-300">{milestone}</span>
    </button>
  );
}

export function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-neutral-400">
      {children}
    </p>
  );
}
