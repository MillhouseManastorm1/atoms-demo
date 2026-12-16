'use client';

import { useState } from 'react';
import { ModeToggle } from '@/components/ui';
import type { ProjectMode, ProjectSummary } from '@/lib/types';
import { HOME_EXAMPLES } from '@/lib/presets';

/**
 * Home entry state (blueprint v4.1 §1.2.2): centred serif headline, one large
 * rounded composer, example prompts and the recent projects — the same real data
 * the workbench uses, no mock placeholders.
 *
 * QA fix (P0#3): submitting from Home now CREATES a project. It used to reuse
 * whichever project was open, so every idea ran inside the previous project and
 * the dropdown filled up with rows all called "Untitled project". The mode picked
 * here travels with the create call, so the run that follows is the mode the user
 * chose.
 */

export type HomeViewProps = {
  projects: ProjectSummary[];
  busy: boolean;
  onOpenProject: (id: string) => void;
  onCreateProject: () => void;
  onSend: (prompt: string, mode: ProjectMode) => void;
};

export default function HomeView({
  projects,
  busy,
  onOpenProject,
  onCreateProject,
  onSend,
}: HomeViewProps) {
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState<ProjectMode>('engineer');

  const disabled = busy || draft.trim().length === 0;

  const submit = () => {
    const prompt = draft.trim();
    if (prompt.length === 0 || busy) return;
    onSend(prompt, mode);
    setDraft('');
  };

  return (
    <div className="flex h-full min-h-0 flex-col items-center overflow-y-auto px-6 py-10">
      <div className="w-full max-w-2xl">
        <p className="text-center text-[11px] font-semibold uppercase tracking-[0.2em] text-[#4F6BFF]">
          Atoms workbench
        </p>
        <h1 className="mt-2 text-center font-serif text-5xl leading-tight tracking-tight text-neutral-900">
          Ideas in. Products out.
        </h1>
        <p className="mt-3 text-center text-sm text-neutral-500">
          Describe what you want. The team writes the files, previews them under a strict sandbox,
          and keeps every version.
        </p>

        <div className="mt-7 rounded-3xl border border-[#E5E7EB] bg-white p-3 shadow-sm">
          <textarea
            id="home-prompt"
            name="home-prompt"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
            rows={3}
            maxLength={4000}
            placeholder="Ask the team to bring your idea to life"
            data-testid="home-composer"
            className="w-full resize-none bg-transparent px-2 py-1 text-sm text-neutral-800 outline-none placeholder:text-neutral-400"
          />
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-2">
              <ModeToggle
                value={mode}
                onChange={setMode}
                disabled={busy}
                testId="home-mode-toggle"
              />
              <span className="font-mono text-[10px] text-neutral-400">{draft.length}/4000</span>
            </div>
            <button
              type="button"
              onClick={submit}
              disabled={disabled}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-[#4F6BFF] text-white disabled:opacity-40"
              title="Create a project from this prompt"
              data-testid="home-send"
            >
              ↑
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap justify-center gap-2">
          {HOME_EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              onClick={() => setDraft(example)}
              data-testid="home-example"
              className="rounded-full border border-[#E5E7EB] bg-white px-3 py-1 text-xs text-neutral-600 hover:border-neutral-300"
            >
              {example}
            </button>
          ))}
        </div>

        <div className="mt-10">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-neutral-400">
              Projects · {projects.length}
            </p>
            <button
              type="button"
              onClick={onCreateProject}
              disabled={busy}
              className="rounded-full border border-[#E5E7EB] bg-white px-3 py-1 text-xs text-neutral-600 hover:border-neutral-300 disabled:opacity-40"
            >
              + New project
            </button>
          </div>

          {projects.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-[#E5E7EB] p-4 text-center text-xs text-neutral-400">
              No projects yet — create one, or reload to re-run the seed bootstrap.
            </p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {projects.map((project) => (
                <li key={project.id}>
                  <button
                    type="button"
                    onClick={() => onOpenProject(project.id)}
                    className="w-full rounded-2xl border border-[#E5E7EB] bg-white p-3 text-left hover:border-[#4F6BFF]/60"
                  >
                    <p className="truncate text-sm font-medium text-neutral-900">{project.title}</p>
                    <p className="mt-1 font-mono text-[10px] text-neutral-400">
                      v{project.currentVersionNumber ?? '–'} · {project.mode} ·{' '}
                      {new Date(project.updatedAt).toLocaleString()}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
