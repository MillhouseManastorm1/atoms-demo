'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { cx } from '@/components/ui';
import { streamingPaths, type StreamingFiles } from '@/lib/client/streaming';
import type { ProjectDetail, VersionDiff } from '@/lib/types';

/**
 * Code panel (blueprint v4.1 §1.2.5): collapsible file tree on the left, a light
 * monospace editor with line numbers on the right, and a Code / Diff switch.
 *
 * `Save` posts the whole snapshot to `POST /api/projects/:id/files`; the server
 * validates it and appends `Version N+1 (source: "manual")`. The Diff view renders
 * the diff the SERVER computed from the two stored snapshots — never a
 * client-side reconstruction.
 *
 * QA fix (P0#2): while a run is open the panel renders the *streaming* content
 * (`streaming`, built in `WorkspaceApp` from the real `file.start`/`file.delta`
 * events) instead of the last committed snapshot, so the 8–30 s of generation is
 * visible as code arriving. It is read-only by construction: a half-written file
 * cannot be saved, and Save/Discard are disabled while it streams.
 */

export type CodePaneProps = {
  detail: ProjectDetail;
  activePath: string | null;
  onSelectPath: (path: string | null) => void;
  onSave: (files: Record<string, string>) => Promise<void>;
  /** Live content of the files the run in progress is writing; null when idle. */
  streaming: StreamingFiles | null;
};

export default function CodePane({
  detail,
  activePath,
  onSelectPath,
  onSave,
  streaming,
}: CodePaneProps) {
  const streamingActive = streaming !== null && streaming.order.length > 0;
  const committedPaths = useMemo(() => Object.keys(detail.files).sort(), [detail.files]);
  const paths = useMemo(
    () => (streamingActive ? streamingPaths(streaming, committedPaths) : committedPaths),
    [committedPaths, streaming, streamingActive],
  );
  const [draft, setDraft] = useState<Record<string, string>>(detail.files);
  const [mode, setMode] = useState<'code' | 'diff'>('code');
  const [treeOpen, setTreeOpen] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraft(detail.files);
    setError(null);
  }, [detail.files]);

  const selectedPath = streamingActive
    ? (streaming.activePath ?? streaming.order[0] ?? null)
    : activePath && draft[activePath] !== undefined
      ? activePath
      : (paths[0] ?? null);
  const selectedSource = streamingActive
    ? (selectedPath ? (streaming.contents[selectedPath] ?? '') : '')
    : selectedPath
      ? draft[selectedPath]
      : '';
  const dirty = useMemo(() => {
    const draftKeys = Object.keys(draft).sort();
    const savedKeys = Object.keys(detail.files).sort();
    if (draftKeys.length !== savedKeys.length) return true;
    return draftKeys.some((key, index) => key !== savedKeys[index] || draft[key] !== detail.files[key]);
  }, [draft, detail.files]);

  const lineCount = selectedSource.split('\n').length;
  // A half-written file has no meaningful diff, so the panel stays on Code.
  const effectiveMode = streamingActive ? 'code' : mode;

  // Follow the writer: the newest chunk has to be the line you can see.
  useEffect(() => {
    if (!streamingActive) return;
    const element = editorRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
  }, [selectedSource, streamingActive]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-[#E5E7EB] px-3 py-2">
        <button
          type="button"
          onClick={() => setTreeOpen((value) => !value)}
          className="rounded-md px-1.5 py-0.5 text-xs text-neutral-500 hover:bg-[#F7F7F5]"
          title={treeOpen ? 'Collapse file tree' : 'Expand file tree'}
        >
          {treeOpen ? '«' : '»'}
        </button>

        <div className="flex rounded-full border border-[#E5E7EB] bg-white p-0.5">
          <button
            type="button"
            onClick={() => setMode('code')}
            data-testid="code-mode-code"
            className={cx(
              'rounded-full px-2.5 py-1 text-xs',
              mode === 'code' ? 'bg-[#EBF0FF] text-[#4F6BFF]' : 'text-neutral-500',
            )}
          >
            Code
          </button>
          <button
            type="button"
            onClick={() => setMode('diff')}
            disabled={streamingActive}
            data-testid="code-mode-diff"
            className={cx(
              'rounded-full px-2.5 py-1 text-xs disabled:opacity-40',
              mode === 'diff' ? 'bg-[#EBF0FF] text-[#4F6BFF]' : 'text-neutral-500',
            )}
          >
            Diff
          </button>
        </div>

        <span className="truncate font-mono text-[11px] text-neutral-400">
          {effectiveMode === 'code'
            ? (selectedPath ?? 'no files')
            : `v${detail.diff?.from?.number ?? '–'} → v${detail.diff?.to.number ?? '–'}`}
        </span>

        <div className="ml-auto flex items-center gap-2">
          {streamingActive ? (
            <span
              className="flex items-center gap-1.5 text-[11px] font-medium text-[#4F6BFF]"
              data-testid="code-streaming-note"
            >
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#4F6BFF]" />
              Alex is writing {selectedPath ?? 'files'}…
            </span>
          ) : dirty ? (
            <span className="text-[11px] text-amber-600">unsaved changes</span>
          ) : null}
          <button
            type="button"
            onClick={() => setDraft(detail.files)}
            disabled={!dirty || saving || streamingActive}
            className="rounded-full border border-[#E5E7EB] px-3 py-1 text-xs text-neutral-600 disabled:opacity-40"
          >
            Discard
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={!dirty || saving || streamingActive}
            className="rounded-full bg-[#4F6BFF] px-3 py-1 text-xs font-medium text-white disabled:opacity-40"
          >
            {saving ? 'Saving…' : 'Save as new version'}
          </button>
        </div>
      </div>

      {error ? (
        <p className="border-b border-red-200 bg-red-50 px-3 py-1.5 font-mono text-[11px] text-red-700">
          save failed: {error}
        </p>
      ) : null}

      <div className="flex min-h-0 flex-1">
        {treeOpen ? (
          <nav className="w-44 shrink-0 overflow-y-auto border-r border-[#E5E7EB] bg-[#F7F7F5] py-2">
            <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-neutral-400">
              Files
            </p>
            {paths.map((path) => (
              <button
                key={path}
                type="button"
                onClick={() => {
                  onSelectPath(path);
                  setMode('code');
                }}
                className={cx(
                  'block w-full truncate px-3 py-1 text-left font-mono text-[11px]',
                  path === selectedPath
                    ? 'bg-[#EBF0FF] text-[#4F6BFF]'
                    : 'text-neutral-600 hover:bg-white',
                )}
                title={path}
              >
                {path}
              </button>
            ))}
          </nav>
        ) : null}

        <div className="min-h-0 flex-1">
          {effectiveMode === 'code' ? (
            <div ref={editorRef} className="flex h-full overflow-auto bg-white">
              <div className="select-none border-r border-[#E5E7EB] bg-[#FCFCFB] px-2 py-3 text-right font-mono text-[11px] leading-5 text-neutral-300">
                {Array.from({ length: lineCount }, (_, index) => (
                  <div key={index}>{index + 1}</div>
                ))}
              </div>
              <textarea
                value={selectedSource}
                readOnly={streamingActive}
                onChange={(event) => {
                  if (!selectedPath || streamingActive) return;
                  const next = event.target.value;
                  setDraft((previous) => ({ ...previous, [selectedPath]: next }));
                }}
                spellCheck={false}
                rows={Math.max(lineCount, 12)}
                data-testid="code-editor"
                data-streaming={streamingActive ? 'true' : 'false'}
                className="min-h-full flex-1 resize-none whitespace-pre bg-white px-3 py-3 font-mono text-[11px] leading-5 text-neutral-800 outline-none read-only:text-neutral-600"
                aria-label={`Edit ${selectedPath ?? 'file'}`}
              />
            </div>
          ) : (
            <DiffView diff={detail.diff} />
          )}
        </div>
      </div>
    </div>
  );
}

function DiffView({ diff }: { diff: VersionDiff | null }) {
  if (!diff || diff.files.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-xs text-neutral-400">
        {diff
          ? `No content change between v${diff.from?.number ?? 0} and v${diff.to.number}.`
          : 'This project has a single version, so there is nothing to diff yet.'}
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto bg-white p-3">
      <p className="mb-2 font-mono text-[11px] text-neutral-500">
        v{diff.from?.number ?? 0} → v{diff.to.number} · {diff.files.length} file(s) · +
        {diff.additions} / −{diff.deletions}
      </p>
      {diff.files.map((file) => (
        <section key={file.path} className="mb-4">
          <p className="mb-1 font-mono text-[11px] font-semibold text-neutral-700">
            {file.path}
            <span className="ml-2 rounded-full bg-[#F7F7F5] px-2 py-0.5 text-[10px] font-normal text-neutral-500">
              {file.status}
            </span>
          </p>
          <pre className="overflow-x-auto rounded-lg border border-[#E5E7EB] bg-[#FCFCFB] p-2 font-mono text-[11px] leading-5">
            {file.patch.split('\n').map((line, index) => (
              <div
                key={`${file.path}-${index}`}
                className={cx(
                  line.startsWith('+')
                    ? 'bg-emerald-50 text-emerald-700'
                    : line.startsWith('-')
                      ? 'bg-red-50 text-red-700'
                      : line.startsWith('@@')
                        ? 'text-[#4F6BFF]'
                        : 'text-neutral-600',
                )}
              >
                {line || ' '}
              </div>
            ))}
          </pre>
        </section>
      ))}
    </div>
  );
}
