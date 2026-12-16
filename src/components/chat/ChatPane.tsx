'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { cx, ModeToggle, Spinner } from '@/components/ui';
import { stepCardsFromEvents, type StepCard } from '@/lib/client/events';
import {
  agentDisplay,
  latestAgent,
  latestSuggestions,
  suggestionsFromEvents,
} from '@/lib/client/view-model';
import { chipsFor } from '@/lib/presets';
import type { ChatMessage, ProjectDetail, ProjectMode, RunEvent, VersionSummary } from '@/lib/types';

/**
 * Left column of the workspace (blueprint v4.1 §1.2.3): identity header, chat
 * stream with real Activity Cards, version milestone cards, follow-up chips and
 * the composer with a true Stop control.
 */

export type RunView = {
  id: string;
  prompt: string;
  events: RunEvent[];
  phase: 'running' | 'completed' | 'stopped' | 'failed';
  error?: string;
  /** Code the server reported (e.g. UPSTREAM_FAILED), when one was sent. */
  errorCode?: string;
  startedAt: number;
};

export type LocalMessage = { id: string; content: string; at: number };

/** Element captured by the preview's Select Element mode (M4 §2 P1.5). */
export type SelectedElement = {
  selector: string;
  tagName: string;
  textContent: string;
  outerHTML: string;
};

export type ChatPaneProps = {
  detail: ProjectDetail;
  run: RunView | null;
  localMessages: LocalMessage[];
  onSend: (prompt: string) => void;
  onStop: () => void;
  onRetry: () => void;
  onOpenPath: (path: string) => void;
  onOpenPreview: () => void;
  onRemix: (version: VersionSummary) => void;
  /** Present while an element is selected in the preview. */
  selectedElement: SelectedElement | null;
  onClearSelection: () => void;
  /** Engineer / Team switch (QA P0#3) — the project's stored mode. */
  mode: ProjectMode;
  onModeChange: (mode: ProjectMode) => void;
  modeBusy: boolean;
  /** True while the preview shows an unresolved runtime error (Crash Lab). */
  runtimeErrorActive: boolean;
};

/** A short, honest one-liner for the failure classes the pipeline can produce. */
function failureHint(error: string | undefined): string {
  const text = (error ?? '').toLowerCase();
  if (text.includes('timeout') || text.includes('timed out')) {
    return 'The model did not answer inside the 120 s budget. Retry, or ask for a smaller change.';
  }
  if (
    text.includes('fetch') ||
    text.includes('network') ||
    text.includes('socket') ||
    text.includes('econn') ||
    text.includes('terminated')
  ) {
    return 'The connection dropped before the run finished. Nothing was committed — retry.';
  }
  if (text.includes('atoms_file') || text.includes('protocol') || text.includes('discarded')) {
    return 'The answer did not follow the file protocol, so the server refused to commit it. Retry usually gets a clean answer.';
  }
  if (text.includes('rejected by validation')) {
    return 'The generated files broke a project rule (path, size or a missing index.html), so nothing was committed.';
  }
  return 'Nothing was committed: the previous version is still the current one.';
}

export default function ChatPane({
  detail,
  run,
  localMessages,
  onSend,
  onStop,
  onRetry,
  onOpenPath,
  onOpenPreview,
  onRemix,
  selectedElement,
  onClearSelection,
  mode,
  onModeChange,
  modeBusy,
  runtimeErrorActive,
}: ChatPaneProps) {
  const [draft, setDraft] = useState('');
  const streamRef = useRef<HTMLDivElement>(null);
  const running = run?.phase === 'running';
  const versionsById = useMemo(() => {
    const map = new Map<string, VersionSummary>();
    for (const version of detail.versions) map.set(version.id, version);
    return map;
  }, [detail.versions]);

  /**
   * Suggestions belong to the code that is open (QA P0#4): the model's own three
   * for the newest committed version, else the per-project defaults. The Crewboard
   * follow-ups used to be hard-coded on every project.
   */
  const chipSet = useMemo(
    () =>
      chipsFor({
        seedKey: detail.project.seedKey,
        suggestions:
          suggestionsFromEvents(run?.events ?? []).length === 3
            ? suggestionsFromEvents(run?.events ?? [])
            : latestSuggestions(detail.messages),
        runtimeErrorActive,
      }),
    [detail.messages, detail.project.seedKey, run?.events, runtimeErrorActive],
  );

  /**
   * Keep the newest message in view (QA P1#5): the first paint used to sit at the
   * top of the transcript with the fresh reply and the Version card off-screen.
   */
  useEffect(() => {
    const element = streamRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
  }, [detail.project.id, detail.messages.length, localMessages.length, run?.events.length]);

  const submit = (value: string) => {
    const prompt = value.trim();
    if (prompt.length === 0 || running) return;
    onSend(prompt);
    setDraft('');
  };

  return (
    <section className="flex h-full min-h-0 flex-col bg-[#F7F7F5]">
      <header className="flex items-center gap-3 border-b border-[#E5E7EB] px-5 py-3">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#4F6BFF] text-xs font-semibold text-white">
          A
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-neutral-900">
            Alex <span className="font-normal text-neutral-400">·</span>{' '}
            <span className="font-normal text-neutral-500">Engineer</span>
          </p>
          <p className="truncate text-[11px] text-neutral-400">
            {mode === 'team' ? 'Team mode · Mike routes, Alex builds' : 'Engineer mode · single stage'}
          </p>
        </div>
        <span className="ml-auto font-mono text-[10px] text-neutral-400">
          v{detail.version?.number ?? '–'}
        </span>
      </header>

      <div
        ref={streamRef}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4"
        data-testid="chat-stream"
      >
        {detail.messages.length === 0 && localMessages.length === 0 && !run ? (
          <div
            className="mx-auto mt-6 max-w-[92%] rounded-2xl border border-dashed border-[#E5E7EB] bg-white/70 px-4 py-5 text-center"
            data-testid="chat-empty-state"
          >
            <p className="font-serif text-lg text-neutral-800">This project has no conversation yet.</p>
            <p className="mx-auto mt-2 max-w-sm text-xs leading-relaxed text-neutral-500">
              Describe the change you want in the box below, or start from one of the three
              follow-ups. Alex writes complete files, the preview runs them under a strict
              sandbox, and every run becomes a new version you can diff and restore.
            </p>
          </div>
        ) : null}

        {detail.messages.map((message) => (
          <MessageBlock
            key={message.id}
            message={message}
            version={
              message.versionId ? (versionsById.get(message.versionId) ?? null) : null
            }
            onOpenPath={onOpenPath}
            onOpenPreview={onOpenPreview}
            onRemix={onRemix}
          />
        ))}

        {localMessages.map((message) => (
          <div key={message.id} className="flex justify-end">
            <div className="max-w-[85%] rounded-2xl border border-[#E5E7EB] bg-white px-3 py-2">
              <p className="whitespace-pre-wrap text-sm text-neutral-800">{message.content}</p>
              <p className="mt-1 text-right font-mono text-[10px] text-neutral-400">
                sending · this run is not committed yet
              </p>
            </div>
          </div>
        ))}

        {run ? (
          <LiveRunCard
            run={run}
            onOpenPath={onOpenPath}
            onOpenPreview={onOpenPreview}
            onRetry={onRetry}
          />
        ) : null}
      </div>

      <div className="border-t border-[#E5E7EB] px-4 py-3">
        {chipSet.hint ? (
          <p className="mb-2 text-[11px] text-neutral-500" data-testid="chip-hint">
            {chipSet.hint}
          </p>
        ) : null}
        {chipSet.chips.length > 0 ? (
          <div
            className="mb-2 flex flex-nowrap items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            data-testid="preset-chips"
          >
            {chipSet.chips.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                onClick={() => setDraft(suggestion)}
                disabled={running}
                data-testid="preset-chip"
                className="shrink-0 whitespace-nowrap rounded-full border border-[#E5E7EB] bg-white px-3 py-1 text-xs text-neutral-600 hover:border-neutral-300 disabled:opacity-40"
              >
                {suggestion}
              </button>
            ))}
          </div>
        ) : null}

        <div className="rounded-2xl border border-[#E5E7EB] bg-white p-2.5 shadow-sm">
          {selectedElement ? (
            <div
              className="mb-2 flex items-center gap-2 rounded-lg bg-[#F5F4F0] px-2 py-1.5"
              data-testid="visual-editor-bar"
            >
              <span className="text-[11px] font-medium text-neutral-500">Visual editor</span>
              <span className="text-[11px] text-neutral-300">|</span>
              <span
                className="flex items-center gap-1 rounded-full border border-[#4F6BFF]/40 bg-[#EBF0FF] px-2 py-0.5 font-mono text-[10px] text-[#4F6BFF]"
                data-testid="visual-editor-chip"
              >
                {selectedElement.tagName.toLowerCase()}
                <button
                  type="button"
                  onClick={onClearSelection}
                  title="Clear the selected element"
                  data-testid="visual-editor-chip-close"
                  className="ml-0.5 text-[11px] leading-none text-[#4F6BFF] hover:text-neutral-900"
                >
                  ×
                </button>
              </span>
            </div>
          ) : null}
          <textarea
            id="composer-input"
            name="composer-input"
            aria-label="Message to the agent team"
            value={draft}
            data-testid="composer-input"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                submit(draft);
              }
            }}
            rows={2}
            maxLength={4000}
            placeholder={
              selectedElement
                ? 'Ask the team to modify the selected element...'
                : 'Ask the team to bring your idea to life'
            }
            className="w-full resize-none bg-transparent px-1 text-sm text-neutral-800 outline-none placeholder:text-neutral-400"
          />
          <div className="mt-1 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ModeToggle
                value={mode}
                onChange={onModeChange}
                disabled={running || modeBusy}
                testId="composer-mode-toggle"
              />
              <span className="font-mono text-[10px] text-neutral-400">
                {draft.length}/4000 · {mode}
              </span>
            </div>
            {running ? (
              <button
                type="button"
                onClick={onStop}
                title="Stop the run"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-black text-white"
              >
                ■
              </button>
            ) : (
              <button
                type="button"
                onClick={() => submit(draft)}
                title="Send"
                data-testid="composer-send"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-[#4F6BFF] text-white disabled:opacity-40"
                disabled={draft.trim().length === 0}
              >
                ↑
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function MessageBlock({
  message,
  version,
  onOpenPath,
  onOpenPreview,
  onRemix,
}: {
  message: ChatMessage;
  version: VersionSummary | null;
  onOpenPath: (path: string) => void;
  onOpenPreview: () => void;
  onRemix: (version: VersionSummary) => void;
}) {
  if (message.role === 'system') {
    return (
      <p
        className="mx-auto max-w-[92%] rounded-xl border border-dashed border-[#E5E7EB] bg-white/60 px-3 py-2 text-center text-[11px] leading-relaxed text-neutral-500"
        data-testid="chat-message"
        data-role="system"
      >
        {message.content}
      </p>
    );
  }

  if (message.role === 'user') {
    return (
      <div className="flex justify-end" data-testid="chat-message" data-role="user">
        <div className="max-w-[85%] rounded-2xl border border-[#E5E7EB] bg-white px-3 py-2">
          <p className="whitespace-pre-wrap text-sm text-neutral-800">{message.content}</p>
          <p className="mt-1 text-right font-mono text-[10px] text-neutral-400">
            {new Date(message.createdAt).toLocaleTimeString()}
          </p>
        </div>
      </div>
    );
  }

  return (
    <article className="rounded-2xl border border-[#E5E7EB] bg-white p-3" data-testid="chat-message" data-role="assistant" data-agent={message.agent ?? 'Alex'}>
      <header className="mb-2 flex items-center gap-2">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#EBF0FF] text-[10px] font-semibold text-[#4F6BFF]">
          {agentDisplay(message.agent).name.slice(0, 1)}
        </span>
        <span className="text-xs font-medium text-neutral-700">{agentDisplay(message.agent).name}</span>
        <span className="text-[11px] text-neutral-400">· {agentDisplay(message.agent).role}</span>
        <span className="ml-auto font-mono text-[10px] text-neutral-400">
          {new Date(message.createdAt).toLocaleTimeString()}
        </span>
      </header>

      {message.events.length > 0 ? (
        <ActivityCard events={message.events} onOpenPath={onOpenPath} />
      ) : null}

      <p className="mt-2 font-serif text-[15px] leading-relaxed text-neutral-800">{message.content}</p>

      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          onClick={onOpenPreview}
          className="rounded-full bg-[#EBF0FF] px-2.5 py-0.5 text-[11px] font-medium text-[#4F6BFF]"
        >
          [Preview]
        </button>
      </div>

      {version ? (
        <div className="mt-3 rounded-xl border border-[#4F6BFF]/60 bg-[#EBF0FF] px-3 py-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-neutral-900">Version {version.number}</span>
            <span className="truncate text-[11px] text-neutral-500">{version.label}</span>
            <button
              type="button"
              onClick={() => onRemix(version)}
              className="ml-auto rounded-full border border-[#4F6BFF]/40 bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#4F6BFF] hover:border-[#4F6BFF]"
            >
              Remix
            </button>
          </div>
        </div>
      ) : null}
    </article>
  );
}

function ActivityCard({
  events,
  running,
  onOpenPath,
}: {
  events: RunEvent[];
  running?: boolean;
  onOpenPath?: (path: string) => void;
}) {
  const [expanded, setExpanded] = useState<boolean>(Boolean(running));
  const { cards, heartbeats } = useMemo(() => stepCardsFromEvents(events), [events]);
  const visible = expanded ? cards : [];
  const label = running ? 'Working Process' : `Processed ${cards.length} steps`;

  return (
    <div className="rounded-xl border border-[#E5E7EB] bg-[#FCFCFB] p-2.5">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center gap-2 text-left"
      >
        {running ? <Spinner /> : null}
        <span className="text-[11px] font-medium text-neutral-700">{label}</span>
        {running ? <span className="text-[11px] text-[#4F6BFF]">Alex is working</span> : null}
        <span className="ml-auto text-[10px] text-neutral-400">{expanded ? '▾' : '▸'}</span>
      </button>

      {visible.length > 0 ? (
        <ol className="mt-2 space-y-1 border-l border-dashed border-[#E5E7EB] pl-3">
          {visible.map((card) => (
            <StepRow key={card.key} card={card} onOpenPath={onOpenPath} />
          ))}
        </ol>
      ) : null}

      {heartbeats > 0 ? (
        <p className="mt-1.5 font-mono text-[10px] text-neutral-400">keep-alive ×{heartbeats}</p>
      ) : null}
    </div>
  );
}

function StepRow({ card, onOpenPath }: { card: StepCard; onOpenPath?: (path: string) => void }) {
  const clickable = Boolean(card.path && onOpenPath);
  const content = (
    <>
      <span className="shrink-0 text-[10px] text-neutral-400">
        {card.kind === 'write' ? '✎' : card.kind === 'version' ? '◆' : card.kind === 'plan' ? '≡' : '·'}
      </span>
      <span
        className={cx(
          'text-[11px] text-neutral-700',
          card.kind === 'plan' ? 'shrink-0 whitespace-nowrap font-medium' : 'truncate',
        )}
      >
        {card.title}
      </span>
      {card.detail ? (
        <span className="min-w-0 flex-1 truncate text-[10px] text-neutral-400">{card.detail}</span>
      ) : null}
    </>
  );

  return (
    <li>
      {clickable ? (
        <button
          type="button"
          onClick={() => onOpenPath?.(card.path as string)}
          className="flex w-full min-w-0 items-center gap-1.5 rounded-md border border-[#E5E7EB] bg-white px-2 py-1 text-left hover:border-[#4F6BFF]/60"
        >
          {content}
        </button>
      ) : (
        <span className="flex min-w-0 items-center gap-1.5 px-2 py-1">{content}</span>
      )}
    </li>
  );
}

function LiveRunCard({
  run,
  onOpenPath,
  onOpenPreview,
  onRetry,
}: {
  run: RunView;
  onOpenPath: (path: string) => void;
  onOpenPreview: () => void;
  onRetry: () => void;
}) {
  const running = run.phase === 'running';
  const failed = run.phase === 'failed';
  // QA P1#7: the live card follows the newest `agent.switch` instead of always
  // saying "Alex · Engineer", so a Team run shows Mike while he is planning.
  const agent = latestAgent(run.events);
  return (
    <article className="rounded-2xl border border-[#4F6BFF]/40 bg-white p-3">
      <header className="mb-2 flex items-center gap-2">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#EBF0FF] text-[10px] font-semibold text-[#4F6BFF]">
          {agent.name.slice(0, 1)}
        </span>
        <span className="text-xs font-medium text-neutral-700">{agent.name}</span>
        <span className="text-[11px] text-neutral-400">· {agent.role}</span>
        <span className="ml-auto font-mono text-[10px] text-neutral-400">
          {running ? 'streaming' : run.phase}
        </span>
      </header>

      <ActivityCard events={run.events} running={running} onOpenPath={onOpenPath} />

      {!running && !failed ? (
        <p className="mt-2 text-[11px] leading-relaxed text-neutral-500">
          {run.phase === 'stopped'
            ? 'Stopped by you — the stream was aborted and no version was written.'
            : 'Run finished — the new version is live in Preview.'}
        </p>
      ) : null}

      {failed ? (
        <div
          className="mt-2 rounded-xl border border-red-200 bg-red-50 p-2.5"
          data-testid="run-failure"
        >
          <p className="text-[11px] font-semibold text-red-800">This run failed.</p>
          <p className="mt-1 break-words font-mono text-[10px] text-red-700" data-testid="run-failure-message">
            {run.error ?? 'unknown error'}
          </p>
          <p className="mt-1 text-[11px] text-red-800">{failureHint(run.error)}</p>
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={onRetry}
              data-testid="run-retry"
              className="rounded-full bg-[#4F6BFF] px-3 py-1 text-[11px] font-semibold text-white hover:bg-[#3B57E8]"
            >
              Retry
            </button>
            <span className="text-[10px] text-neutral-500">sends the same request again</span>
          </div>
        </div>
      ) : null}

      {!running ? (
        <div className="mt-2">
          <button
            type="button"
            onClick={onOpenPreview}
            className="rounded-full bg-[#EBF0FF] px-2.5 py-0.5 text-[11px] font-medium text-[#4F6BFF]"
          >
            [Preview]
          </button>
        </div>
      ) : null}
    </article>
  );
}
