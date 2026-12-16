'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import ChatPane, {
  type LocalMessage,
  type RunView,
  type SelectedElement,
} from '@/components/chat/ChatPane';
import HomeView from '@/components/HomeView';
import { cx, Spinner } from '@/components/ui';
import CodePane from '@/components/workspace/CodePane';
import DataPane from '@/components/workspace/DataPane';
import PreviewPane, { type ResolveState } from '@/components/workspace/PreviewPane';
import PublishPopover from '@/components/workspace/PublishPopover';
import VersionsPane from '@/components/workspace/VersionsPane';
import * as api from '@/lib/client/api';
import { ApiClientError } from '@/lib/client/api';
import { localId } from '@/lib/client/id';
import { streamRun, type RunRequestBody, type RuntimeErrorPayload } from '@/lib/client/run-stream';
import {
  EMPTY_STREAMING,
  isStreamingEvent,
  reduceStreaming,
  type StreamingFiles,
} from '@/lib/client/streaming';
import { titleFromPrompt } from '@/lib/client/view-model';
import type {
  ProjectDetail,
  ProjectMode,
  ProjectSummary,
  PublicationSummary,
  RunEvent,
  VersionSummary,
} from '@/lib/types';

/**
 * Workspace shell (blueprint v4.1 §1.2 / §6-M1).
 *
 * Everything on screen comes from the REST contract: the bootstrap cookie, the
 * project list, the current snapshot, the version chain and the server-computed
 * diff. The only client-only state is the run that is currently streaming, and it
 * is dropped the moment the server's committed messages come back.
 */

type Tab = 'preview' | 'code' | 'versions' | 'data';
type Status = 'loading' | 'ready' | 'error';

/** One run request, kept verbatim so Retry can replay exactly this. */
type RunRequest = RunRequestBody & { prompt: string };

/**
 * Tier 1 §T1-D3: `Data` is the fourth surface — the workbench view of what the
 * project has actually written into PostgreSQL, in both the preview and the
 * public domain. It sits last because it is an inspection tool, not part of the
 * build loop.
 */
const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'preview', label: 'Preview' },
  { id: 'code', label: 'Code' },
  { id: 'versions', label: 'Versions' },
  { id: 'data', label: 'Data' },
];

/**
 * Streaming events arrive per token; folding them into React state on every event
 * would re-render the Code panel hundreds of times a second. They are buffered and
 * folded once per 80 ms window instead (QA P0#2 asks for exactly this).
 */
const STREAM_FLUSH_MS = 80;

export default function WorkspaceApp() {
  const [status, setStatus] = useState<Status>('loading');
  const [errorText, setErrorText] = useState<string>('');
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [view, setView] = useState<'home' | 'workspace'>('workspace');
  const [tab, setTab] = useState<Tab>('preview');
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [run, setRun] = useState<RunView | null>(null);
  const [localMessages, setLocalMessages] = useState<LocalMessage[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<'create' | 'delete' | null>(null);
  const [versionsBusy, setVersionsBusy] = useState<'restore' | 'remix' | null>(null);
  const [resolveState, setResolveState] = useState<ResolveState>({ kind: 'idle' });
  const [selectedElement, setSelectedElement] = useState<SelectedElement | null>(null);
  const [streaming, setStreaming] = useState<StreamingFiles>(EMPTY_STREAMING);
  const [modeBusy, setModeBusy] = useState(false);
  const [previewErrorActive, setPreviewErrorActive] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  /** Exactly what was sent last, so Retry replays the same request. */
  const lastRunRequestRef = useRef<RunRequest | null>(null);
  /** Streaming fold state + its 80 ms buffer (see STREAM_FLUSH_MS). */
  const streamStateRef = useRef<StreamingFiles>(EMPTY_STREAMING);
  const streamBufferRef = useRef<RunEvent[]>([]);
  const flushTimerRef = useRef<number | null>(null);
  /**
   * Bumped by every project change. A run captures it on start and may only write
   * back state while it still matches — aborting the stream is not enough, because
   * the `finally` of an aborted run still re-reads its own project and would
   * otherwise paint the project the user just left over the one they opened.
   */
  const epochRef = useRef(0);

  const running = run?.phase === 'running';

  const refreshProjects = useCallback(async (): Promise<ProjectSummary[]> => {
    const list = await api.listProjects();
    setProjects(list);
    return list;
  }, []);

  /** Fold whatever the buffer holds into the streaming state, right now. */
  const flushStreaming = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const pending = streamBufferRef.current;
    if (pending.length === 0) return;
    streamBufferRef.current = [];
    streamStateRef.current = reduceStreaming(streamStateRef.current, pending);
    setStreaming(streamStateRef.current);
  }, []);

  /** Buffer one event; the fold happens once per 80 ms window. */
  const feedStreaming = useCallback(
    (event: RunEvent) => {
      if (event.type === 'version.created') {
        // Committed: the Code panel switches back to the committed snapshot.
        streamBufferRef.current = [];
        streamStateRef.current = EMPTY_STREAMING;
        setStreaming(EMPTY_STREAMING);
        return;
      }
      if (!isStreamingEvent(event)) return;
      streamBufferRef.current.push(event);
      if (flushTimerRef.current !== null) return;
      flushTimerRef.current = window.setTimeout(() => {
        flushTimerRef.current = null;
        flushStreaming();
      }, STREAM_FLUSH_MS);
    },
    [flushStreaming],
  );

  const clearStreaming = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    streamBufferRef.current = [];
    streamStateRef.current = EMPTY_STREAMING;
    setStreaming(EMPTY_STREAMING);
  }, []);

  useEffect(
    () => () => {
      if (flushTimerRef.current !== null) window.clearTimeout(flushTimerRef.current);
    },
    [],
  );

  /** Keep `?p=<projectId>` in the URL so F5 lands on the same project (P1#7). */
  const syncUrl = useCallback((projectId: string | null) => {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (projectId) url.searchParams.set('p', projectId);
    else url.searchParams.delete('p');
    window.history.replaceState(null, '', url.toString());
  }, []);

  /**
   * Everything transient belongs to ONE project (QA P0#1). Switching project,
   * creating one, deleting one or going Home all call this, and it aborts any
   * request still in flight so a late callback cannot write into the new project.
   */
  const resetTransient = useCallback(() => {
    epochRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    clearStreaming();
    setRun(null);
    setLocalMessages([]);
    setSelectedElement(null);
    setResolveState({ kind: 'idle' });
    setPreviewErrorActive(false);
  }, [clearStreaming]);

  const openProject = useCallback(
    async (id: string) => {
      resetTransient();
      setActivePath(null);
      syncUrl(id);
      const next = await api.getProject(id);
      setDetail(next);
      setView('workspace');
      setTab('preview');
    },
    [resetTransient, syncUrl],
  );

  const goHome = useCallback(() => {
    resetTransient();
    setView('home');
    syncUrl(null);
  }, [resetTransient, syncUrl]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const boot = await api.bootstrapWorkspace();
        if (cancelled) return;
        setProjects(boot.projects);
        // QA P1#7: the URL wins over the workspace's active project, and an id
        // that no longer exists falls back to the seed instead of a blank screen.
        const requested = new URLSearchParams(window.location.search).get('p');
        const candidates = requested ? [requested, boot.activeProjectId] : [boot.activeProjectId];
        let opened = false;
        for (const candidate of candidates) {
          if (!candidate) continue;
          const loaded = await api.getProject(candidate).catch(() => null);
          if (cancelled) return;
          if (loaded) {
            setDetail(loaded);
            syncUrl(loaded.project.id);
            opened = true;
            break;
          }
        }
        if (!opened) syncUrl(null);
        setStatus('ready');
      } catch (err) {
        if (cancelled) return;
        setStatus('error');
        setErrorText(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [syncUrl]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  /**
   * One place that performs a run and reports it honestly.
   *
   * A `run.failed` event is a failure even though the HTTP stream stayed open —
   * the server sent it after writing nothing — so it is read from the events and
   * not inferred from the transport. `version.created` is the only event that
   * makes a run a success.
   */
  const startRun = useCallback(
    async (request: RunRequest, displayPrompt: string, target?: ProjectDetail) => {
      // `target` lets a just-created project start its first run before React has
      // committed the new `detail` to state (Home → create → run).
      const active = target ?? detail;
      if (!active || running) return;
      const projectId = active.project.id;
      const runId = localId('run');
      const epoch = epochRef.current;
      lastRunRequestRef.current = request;
      const isVisual = request.trigger === 'visual_edit';

      clearStreaming();
      setView('workspace');
      setLocalMessages((previous) => [
        ...previous,
        { id: runId, content: displayPrompt, at: Date.now() },
      ]);
      setRun({ id: runId, prompt: displayPrompt, events: [], phase: 'running', startedAt: Date.now() });
      setTab('code');

      const controller = new AbortController();
      abortRef.current = controller;
      const events: RunEvent[] = [];
      let committed = false;
      let succeeded = false;

      try {
        await streamRun(projectId, request, controller.signal, {
          onEvent: (event) => {
            events.push(event);
            const snapshot = [...events];
            setRun((previous) =>
              previous && previous.id === runId ? { ...previous, events: snapshot } : previous,
            );
            if (event.type === 'version.created') committed = true;
            if (event.type === 'version.created' || event.type === 'run.completed') setTab('preview');
            feedStreaming(event);
          },
        });

        const failure = events.find((event) => event.type === 'run.failed');
        const aborted = controller.signal.aborted || events.some((event) => event.type === 'run.aborted');
        // A committed version or a chat_only reply both land in the message table,
        // so both make the optimistic bubble redundant.
        succeeded = !failure && !aborted;

        if (failure) {
          const message = String(failure.message ?? 'The run failed.');
          setRun((previous) =>
            previous && previous.id === runId
              ? {
                  ...previous,
                  phase: 'failed',
                  error: message,
                  errorCode: String(failure.code ?? ''),
                }
              : previous,
          );
        } else {
          setRun((previous) =>
            previous && previous.id === runId && previous.phase === 'running'
              ? { ...previous, phase: aborted ? 'stopped' : 'completed' }
              : previous,
          );
        }

        // The chip belongs to the element the run just changed: once that change
        // is committed it is stale, so it is dropped rather than left pointing at
        // a selector that may no longer match.
        if (isVisual && committed) setSelectedElement(null);
      } catch (err) {
        const aborted = controller.signal.aborted;
        setRun((previous) =>
          previous && previous.id === runId
            ? {
                ...previous,
                phase: aborted ? 'stopped' : 'failed',
                error: aborted || !(err instanceof Error) ? String(err) : err.message,
                errorCode: err instanceof ApiClientError ? err.code : undefined,
              }
            : previous,
        );
      } finally {
        abortRef.current = null;
        // The user may have switched project (or created one) while this stream was
        // open. In that case every write below would paint the wrong project, so the
        // run stops here: its own state was already reset by `resetTransient`.
        if (epochRef.current !== epoch) return;
        await refreshProjects().catch(() => undefined);
        // Re-read the project so the Preview/Code panes show the committed version
        // the moment the stream finishes (the run already wrote it atomically).
        const refreshed = await api.getProject(projectId).catch(() => null);
        if (epochRef.current !== epoch) return;
        if (refreshed) setDetail(refreshed);
        // QA P0#1: once the committed messages are in `detail`, the optimistic
        // bubble and the run card have no reason to exist — leaving them behind is
        // what leaked a previous project's "Visual edit · h1" into a new one.
        if (succeeded) {
          clearStreaming();
          setRun(null);
          setLocalMessages((previous) => previous.filter((message) => message.id !== runId));
        }
      }
    },
    [clearStreaming, detail, feedStreaming, refreshProjects, running],
  );

  const handleSend = useCallback(
    async (prompt: string) => {
      if (!detail || running) return;
      // With an element selected the same composer sends a `visual_edit` run;
      // the chip is the only thing that decides the trigger (§2 P1.5).
      const request: RunRequest = selectedElement
        ? {
            prompt,
            trigger: 'visual_edit',
            selectedElement: {
              selector: selectedElement.selector,
              tagName: selectedElement.tagName,
              textContent: selectedElement.textContent.slice(0, 500),
              outerHTML: selectedElement.outerHTML.slice(0, 2000),
            },
          }
        : { prompt, trigger: 'prompt' };
      await startRun(request, selectedElement ? `Visual edit · ${selectedElement.tagName}` : prompt);
    },
    [detail, running, selectedElement, startRun],
  );

  /** Retry replays the stored request verbatim; failures write no version. */
  const handleRetry = useCallback(() => {
    const request = lastRunRequestRef.current;
    if (!request || running) return;
    void startRun(request, request.prompt);
  }, [running, startRun]);

  const handleElementSelected = useCallback((element: SelectedElement) => {
    setSelectedElement(element);
    setNotice(`Selected <${element.tagName.toLowerCase()}> — describe the change you want`);
  }, []);

  const handleSelectionCleared = useCallback(() => {
    setSelectedElement(null);
  }, []);

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    setRun((previous) => (previous ? { ...previous, phase: 'stopped' } : previous));
  }, []);

  /**
   * Issue Report → `trigger: "resolve"` (§7.2-6 wiring).
   *
   * The bridge payload travels verbatim; the server derives the signature the
   * circuit breaker counts. A 409 means the breaker is open, and that is rendered
   * as the "describe the fix manually" state rather than a generic failure. A
   * `run.failed` inside the stream is the honest failure path (it is what the
   * server counts), so it is surfaced as well instead of being read as success.
   */
  const handleResolve = useCallback(
    async (error: RuntimeErrorPayload) => {
      if (!detail || running) return;
      const projectId = detail.project.id;
      const runId = localId('run');
      const epoch = epochRef.current;

      clearStreaming();
      setView('workspace');
      setLocalMessages((previous) => [
        ...previous,
        { id: runId, content: `Resolve · ${error.message}`, at: Date.now() },
      ]);
      setRun({
        id: runId,
        prompt: `Resolve · ${error.message}`,
        events: [],
        phase: 'running',
        startedAt: Date.now(),
      });
      lastRunRequestRef.current = {
        trigger: 'resolve',
        prompt: 'Fix the runtime error captured from the preview.',
        runtimeError: error,
      };
      setResolveState({ kind: 'running' });
      setTab('code');

      const controller = new AbortController();
      abortRef.current = controller;
      const events: RunEvent[] = [];

      try {
        await streamRun(
          projectId,
          {
            trigger: 'resolve',
            prompt: 'Fix the runtime error captured from the preview.',
            runtimeError: error,
          },
          controller.signal,
          {
            onEvent: (event) => {
              events.push(event);
              const snapshot = [...events];
              setRun((previous) =>
                previous && previous.id === runId ? { ...previous, events: snapshot } : previous,
              );
              if (event.type === 'version.created' || event.type === 'run.completed') {
                setTab('preview');
              }
              feedStreaming(event);
            },
          },
        );

        const aborted = controller.signal.aborted;
        const failure = events.find((event) => event.type === 'run.failed');
        const wasAborted = aborted || events.some((event) => event.type === 'run.aborted');

        if (failure) {
          const message = String(failure.message ?? 'The resolve run failed.');
          setRun((previous) =>
            previous && previous.id === runId ? { ...previous, phase: 'failed', error: message } : previous,
          );
          setResolveState({ kind: 'failed', message });
          return;
        }
        if (wasAborted) {
          setRun((previous) =>
            previous && previous.id === runId ? { ...previous, phase: 'stopped' } : previous,
          );
          setResolveState({ kind: 'idle' });
          return;
        }

        setRun((previous) =>
          previous && previous.id === runId && previous.phase === 'running'
            ? { ...previous, phase: 'completed' }
            : previous,
        );
        const refreshed = await api.getProject(projectId);
        // Same guard as `startRun`: a project switch during the run wins.
        if (epochRef.current !== epoch) return;
        setDetail(refreshed);
        setResolveState({ kind: 'idle' });
        setNotice('Resolved — a new version was committed');
        // QA P0#1: the committed messages are now in `detail`; the optimistic
        // bubble and the finished run card are dropped rather than left behind.
        clearStreaming();
        setRun(null);
        setLocalMessages((previous) => previous.filter((message) => message.id !== runId));
        await refreshProjects().catch(() => undefined);
      } catch (err) {
        const aborted = controller.signal.aborted;
        const message = err instanceof Error ? err.message : String(err);
        setRun((previous) =>
          previous && previous.id === runId
            ? { ...previous, phase: aborted ? 'stopped' : 'failed', error: message }
            : previous,
        );
        if (!aborted && err instanceof ApiClientError && err.status === 409) {
          // The signature circuit (§7.2-6): one-click retries are over for this error.
          setResolveState({ kind: 'blocked', message });
        } else if (!aborted) {
          setResolveState({ kind: 'failed', message });
        }
      } finally {
        abortRef.current = null;
      }
    },
    [detail, refreshProjects, running],
  );

  /** Append-only restore: the server copies the snapshot into `Version N+1 (restore)`. */
  const handleRestore = useCallback(
    async (version: VersionSummary) => {
      if (!detail || versionsBusy) return;
      setVersionsBusy('restore');
      try {
        const restored = await api.restoreVersion(detail.project.id, version.id);
        const refreshed = await api.getProject(detail.project.id);
        setDetail(refreshed);
        setResolveState({ kind: 'idle' });
        setNotice(
          `Restored Version ${restored.restoredFrom.number} as Version ${restored.version.number} — every earlier version is still stored`,
        );
        await refreshProjects().catch(() => undefined);
      } catch (err) {
        setNotice(err instanceof Error ? err.message : String(err));
      } finally {
        setVersionsBusy(null);
      }
    },
    [detail, refreshProjects, versionsBusy],
  );

  /** Remix: fork the snapshot into a NEW project with a cleared conversation. */
  const handleRemix = useCallback(
    async (version: VersionSummary) => {
      if (!detail || versionsBusy) return;
      setVersionsBusy('remix');
      try {
        const forked = await api.remixProject(detail.project.id, { versionId: version.id });
        resetTransient();
        await refreshProjects().catch(() => undefined);
        setDetail(forked);
        setView('workspace');
        setTab('preview');
        setActivePath(null);
        syncUrl(forked.project.id);
        setNotice(`Remixed Version ${version.number} into a new project (conversation cleared)`);
      } catch (err) {
        setNotice(err instanceof Error ? err.message : String(err));
      } finally {
        setVersionsBusy(null);
      }
    },
    [detail, refreshProjects, resetTransient, syncUrl, versionsBusy],
  );

  const handleSaveFiles = useCallback(
    async (files: Record<string, string>) => {
      if (!detail) return;
      const saved = await api.saveProjectFiles(detail.project.id, files);
      const refreshed = await api.getProject(detail.project.id);
      setDetail(refreshed);
      setNotice(`Saved Version ${saved.version.number} · source: ${saved.version.source}`);
      await refreshProjects().catch(() => undefined);
    },
    [detail, refreshProjects],
  );

  const handleCreateProject = useCallback(async () => {
    setBusy('create');
    try {
      const created = await api.createProject({ title: 'Untitled project' });
      resetTransient();
      await refreshProjects().catch(() => undefined);
      setDetail(created);
      setView('workspace');
      setTab('code');
      setActivePath('index.html');
      syncUrl(created.project.id);
      setNotice('Project created with a starter index.html');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [refreshProjects, resetTransient, syncUrl]);

  /**
   * Home → a real new project → its first run (QA P0#3).
   *
   * The old path reused whatever project was open, so the prompt ran inside the
   * previous project and its optimistic bubble stayed there. Now the project is
   * created with the chosen mode and a title derived from the prompt, the transient
   * state is reset, and the run is started against the project that was just
   * created (not against a stale `detail`).
   */
  const handleHomeSend = useCallback(
    async (prompt: string, mode: ProjectMode) => {
      if (busy !== null || running) return;
      setBusy('create');
      try {
        const created = await api.createProject({ title: titleFromPrompt(prompt), mode });
        resetTransient();
        setDetail(created);
        setView('workspace');
        setTab('code');
        syncUrl(created.project.id);
        await refreshProjects().catch(() => undefined);
        await startRun({ prompt, trigger: 'prompt' }, prompt, created);
      } catch (err) {
        setNotice(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(null);
      }
    },
    [busy, refreshProjects, resetTransient, running, startRun, syncUrl],
  );

  /**
   * Engineer / Team switch inside the workbench (QA P0#3).
   *
   * The stored project mode is the single source of truth for both the badge and
   * the next `POST /runs`, so the control cannot drift from what the server does.
   */
  const handleModeChange = useCallback(
    async (mode: ProjectMode) => {
      if (!detail || modeBusy || mode === detail.project.mode) return;
      setModeBusy(true);
      try {
        await api.updateProjectMode(detail.project.id, mode);
        const refreshed = await api.getProject(detail.project.id);
        setDetail(refreshed);
        await refreshProjects().catch(() => undefined);
        setNotice(
          mode === 'team'
            ? 'Team mode — Mike plans first, then Alex writes the files'
            : 'Engineer mode — one stage, Alex writes the files directly',
        );
      } catch (err) {
        setNotice(err instanceof Error ? err.message : String(err));
      } finally {
        setModeBusy(false);
      }
    },
    [detail, modeBusy, refreshProjects],
  );

  const handleDeleteProject = useCallback(async () => {
    if (!detail) return;
    if (!window.confirm(`Delete "${detail.project.title}" and all of its versions?`)) return;
    setBusy('delete');
    try {
      await api.deleteProject(detail.project.id);
      resetTransient();
      const list = await refreshProjects();
      const next = list[0] ?? null;
      if (next) {
        const nextDetail = await api.getProject(next.id);
        setDetail(nextDetail);
        syncUrl(nextDetail.project.id);
      } else {
        setDetail(null);
        setView('home');
        syncUrl(null);
      }
      setNotice('Project deleted');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [detail, refreshProjects, resetTransient, syncUrl]);

  /**
   * S15-07: the publish control performs the mutation and the shell only stores the
   * row the server returned. The `Live · vN` badge therefore cannot drift from the
   * database, and switching projects takes the new project's row with it.
   */
  const handlePublicationChange = useCallback((publication: PublicationSummary) => {
    setDetail((previous) => (previous === null ? previous : { ...previous, publication }));
  }, []);

  const openPath = useCallback((path: string) => {
    setActivePath(path);
    setTab('code');
  }, []);

  if (status === 'loading') {
    return (
      <div className="flex h-screen items-center justify-center gap-3 bg-paper text-sm text-neutral-500">
        <Spinner />
        Bootstrapping workspace…
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="flex h-screen items-center justify-center bg-paper px-6">
        <div className="w-full max-w-md rounded-2xl border border-[#E5E7EB] bg-white p-5">
          <h1 className="text-sm font-semibold text-neutral-900">Workspace could not start</h1>
          <p className="mt-2 whitespace-pre-wrap font-mono text-[11px] text-red-600">{errorText}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 rounded-full bg-[#4F6BFF] px-3 py-1.5 text-xs font-medium text-white"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const followingTab: Tab | null =
    run?.phase === 'running' ? 'code' : run?.phase === 'completed' ? 'preview' : null;

  return (
    <div className="flex h-screen flex-col bg-paper">
      <header className="flex items-center gap-3 border-b border-[#E5E7EB] bg-[#F7F7F5] px-4 py-2">
        <button
          type="button"
          onClick={goHome}
          data-testid="brand-home"
          className="flex items-center gap-2 text-sm font-semibold text-neutral-900"
        >
          <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-[#4F6BFF] text-[11px] font-bold text-white">
            A
          </span>
          Atoms
        </button>
        <button
          type="button"
          onClick={() => setView('workspace')}
          data-testid="view-workbench"
          className={cx(
            'rounded-full px-2.5 py-1 text-xs',
            view === 'workspace' ? 'bg-white text-neutral-900 shadow-sm' : 'text-neutral-500',
          )}
        >
          Workbench
        </button>

        <div className="ml-auto flex items-center gap-2">
          <span className="font-mono text-[10px] text-neutral-400">
            {projects.length}/15 projects
          </span>
          <button
            type="button"
            onClick={handleCreateProject}
            disabled={busy !== null}
            className="rounded-full border border-[#E5E7EB] bg-white px-3 py-1 text-xs text-neutral-600 hover:border-neutral-300 disabled:opacity-40"
          >
            {busy === 'create' ? 'Creating…' : '+ New project'}
          </button>
          {/* QA P1#7: Delete belongs to a project, so it is not offered on Home. */}
          {detail && view === 'workspace' ? (
            <PublishPopover
              key={detail.project.id}
              projectId={detail.project.id}
              versions={detail.versions}
              draftVersionNumber={detail.version?.number ?? null}
              publication={detail.publication}
              disabled={running}
              onPublicationChange={handlePublicationChange}
            />
          ) : null}
          {detail && view === 'workspace' ? (
            <button
              type="button"
              onClick={handleDeleteProject}
              disabled={busy !== null}
              data-testid="project-delete"
              className="rounded-full border border-[#E5E7EB] bg-white px-3 py-1 text-xs text-red-600 hover:border-red-300 disabled:opacity-40"
            >
              {busy === 'delete' ? 'Deleting…' : 'Delete'}
            </button>
          ) : null}
        </div>
      </header>

      <main className="grid min-h-0 flex-1">
        {view === 'home' || !detail ? (
          <HomeView
            projects={projects}
            busy={busy !== null}
            onOpenProject={openProject}
            onCreateProject={handleCreateProject}
            onSend={handleHomeSend}
          />
        ) : (
          <div
            className="grid min-h-0 overflow-hidden"
            style={{ gridTemplateColumns: leftCollapsed ? '0% 100%' : '38% 62%' }}
          >
            <div className={cx('min-h-0 overflow-hidden', leftCollapsed && 'hidden')}>
              <ChatPane
                detail={detail}
                run={run}
                localMessages={localMessages}
                onSend={handleSend}
                onStop={handleStop}
                onRetry={handleRetry}
                onOpenPath={openPath}
                onOpenPreview={() => setTab('preview')}
                onRemix={handleRemix}
                selectedElement={selectedElement}
                onClearSelection={handleSelectionCleared}
                mode={detail.project.mode}
                onModeChange={handleModeChange}
                modeBusy={modeBusy}
                runtimeErrorActive={previewErrorActive}
              />
            </div>

            <section
              data-testid="workspace-surface"
              data-following={running ? 'true' : 'false'}
              className="flex min-h-0 flex-col bg-white"
              style={running ? { boxShadow: 'inset 0 0 0 2px #4F6BFF' } : undefined}
            >
              <div className="flex flex-wrap items-center gap-2 border-b border-[#E5E7EB] bg-[#F5F4F0] px-3 py-2">
                <button
                  type="button"
                  onClick={() => setLeftCollapsed((value) => !value)}
                  title={leftCollapsed ? 'Show chat' : 'Hide chat'}
                  className="rounded-md px-1.5 py-0.5 text-xs text-neutral-500 hover:bg-white"
                >
                  {leftCollapsed ? '»' : '«'}
                </button>

                <select
                  id="project-select"
                  name="project-select"
                  value={detail.project.id}
                  onChange={(event) => {
                    void openProject(event.target.value);
                  }}
                  data-testid="project-select"
                  className="max-w-[14rem] truncate rounded-full border border-[#E5E7EB] bg-white px-2.5 py-1 text-xs text-neutral-700"
                  aria-label="Switch project"
                >
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.title}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => setTab('versions')}
                  title="Version history"
                  className="rounded-full border border-[#E5E7EB] bg-white px-2 py-1 text-xs text-neutral-500"
                >
                  ↺
                </button>

                <nav className="mx-auto flex rounded-full border border-[#E5E7EB] bg-white p-0.5">
                  {TABS.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => setTab(entry.id)}
                      data-testid={`tab-${entry.id}`}
                      className={cx(
                        'relative rounded-full px-3 py-1 text-xs',
                        tab === entry.id
                          ? 'bg-[#EBF0FF] text-[#4F6BFF]'
                          : 'text-neutral-500 hover:text-neutral-900',
                      )}
                    >
                      {entry.label}
                      {followingTab === entry.id ? (
                        <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-[#4F6BFF]" />
                      ) : null}
                    </button>
                  ))}
                </nav>

                {running ? (
                  <span
                    data-testid="following-agents"
                    className="flex items-center gap-1.5 rounded-full bg-[#EBF0FF] px-2.5 py-1 text-[11px] font-medium text-[#4F6BFF]"
                  >
                    <Spinner className="h-3 w-3" />
                    Following agents •
                  </span>
                ) : (
                  <span className="font-mono text-[10px] text-neutral-400" data-testid="current-version">
                    v{detail.version?.number ?? '–'} · {detail.files ? Object.keys(detail.files).length : 0} files
                  </span>
                )}
              </div>

              <div className={cx('min-h-0 flex-1', tab !== 'preview' && 'hidden')}>
                <PreviewPane
                  projectId={detail.project.id}
                  files={detail.files}
                  onFileOpen={openPath}
                  resolveState={resolveState}
                  onResolve={handleResolve}
                  onElementSelected={handleElementSelected}
                  onSelectionCleared={handleSelectionCleared}
                  onErrorStateChange={setPreviewErrorActive}
                />
              </div>

              <div className={cx('min-h-0 flex-1', tab !== 'code' && 'hidden')}>
                <CodePane
                  detail={detail}
                  activePath={activePath}
                  onSelectPath={setActivePath}
                  onSave={handleSaveFiles}
                  streaming={running ? streaming : null}
                />
              </div>

              <div className={cx('min-h-0 flex-1', tab !== 'versions' && 'hidden')}>
                <VersionsPane
                  versions={detail.versions}
                  currentVersionId={detail.project.currentVersionId}
                  busy={versionsBusy}
                  onRestore={handleRestore}
                  onRemix={handleRemix}
                  onOpenCode={() => setTab('code')}
                />
              </div>

              {/*
                Tier 1 §T1-D3 — the Data tab is mounted only while it is the
                active tab, unlike the three panes above. It is a live read of
                PostgreSQL, so re-opening it must re-read; keeping it mounted
                behind `hidden` would show whatever the census said the first
                time the project was opened. `key` re-runs that read for a
                project switch even when the tab stays open.
              */}
              {tab === 'data' ? (
                <div className="min-h-0 flex-1" data-testid="data-tab-surface">
                  <DataPane key={detail.project.id} projectId={detail.project.id} onNotice={setNotice} />
                </div>
              ) : null}
            </section>
          </div>
        )}
      </main>

      {notice ? (
        <div className="pointer-events-none fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full border border-[#E5E7EB] bg-white px-4 py-2 text-xs text-neutral-700 shadow-lg">
          {notice}
        </div>
      ) : null}
    </div>
  );
}
