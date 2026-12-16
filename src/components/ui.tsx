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

/**
 * Engineer / Team switch (QA P0#3).
 *
 * Engineer: one stage, faster. Team: Mike plans first, then Alex writes the files.
 * The two labels carry that in their `title`, so the control is legible without a
 * paragraph of help text next to the composer.
 */
export const MODE_HELP: Record<'engineer' | 'team', string> = {
  engineer: 'Engineer — one stage, faster: Alex writes the files directly.',
  team: 'Team — Mike plans the change first, then Alex writes the files.',
};

export function ModeToggle({
  value,
  onChange,
  disabled,
  testId = 'mode-toggle',
}: {
  value: 'engineer' | 'team';
  onChange: (mode: 'engineer' | 'team') => void;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <div
      className="flex items-center gap-0.5 rounded-full border border-[#E5E7EB] bg-white p-0.5"
      role="group"
      aria-label="Execution mode"
      data-testid={testId}
    >
      {(['engineer', 'team'] as const).map((mode) => (
        <button
          key={mode}
          type="button"
          onClick={() => onChange(mode)}
          disabled={disabled}
          title={MODE_HELP[mode]}
          aria-pressed={value === mode}
          data-testid={`mode-${mode}`}
          className={cx(
            'rounded-full px-2.5 py-0.5 text-[11px] font-medium capitalize transition disabled:opacity-40',
            value === mode ? 'bg-[#EBF0FF] text-[#4F6BFF]' : 'text-neutral-500 hover:text-neutral-900',
          )}
        >
          {mode}
        </button>
      ))}
    </div>
  );
}
