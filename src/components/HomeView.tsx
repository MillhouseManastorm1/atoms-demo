'use client';

import { useState } from 'react';
import type { ProjectSummary } from '@/lib/types';

/**
 * Home entry state (blueprint v4.1 §1.2.2): centred serif headline, one large
 * rounded composer, example prompts and the recent projects — the same real data
 * the workbench uses, no mock placeholders.
 */

export type HomeViewProps = {
  projects: ProjectSummary[];
  busy: boolean;
  onOpenProject: (id: string) => void;
  onCreateProject: () => void;
  onSend: (prompt: string) => void;
};

const EXAMPLES = [
  'A quiet portfolio site for a photographer',
  'A habit tracker with streaks and weekly review',
  'A pricing page with three tiers and a FAQ',
];

export default function HomeView({
  projects,
  busy,
  onOpenProject,
  onCreateProject,
  onSend,
}: HomeViewProps) {
  const [draft, setDraft] = useState('');

  const submit = () => {
    const prompt = draft.trim();
    if (prompt.length === 0) return;
    onSend(prompt);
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
            className="w-full resize-none bg-transparent px-2 py-1 text-sm text-neutral-800 outline-none placeholder:text-neutral-400"
          />
          <div className="flex items-center justify-between px-1">
            <span className="font-mono text-[10px] text-neutral-400">{draft.length}/4000</span>
            <button
              type="button"
              onClick={submit}
              disabled={draft.trim().length === 0}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-[#4F6BFF] text-white disabled:opacity-40"
              title="Send to the team"
            >
              ↑
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap justify-center gap-2">
          {EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              onClick={() => setDraft(example)}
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
