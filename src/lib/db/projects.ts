import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { computeVersionDiff } from '@/lib/diff';
import { AppError } from '@/lib/errors';
import { STARTER_FILES } from '@/lib/seed/fixtures';
import { getDb } from './client';
import { messages, projects, versions } from './schema';
import type {
  ChatMessage,
  ProjectDetail,
  ProjectMode,
  ProjectSummary,
  RunEvent,
  SaveFilesResponse,
  VersionDiff,
  VersionSource,
  VersionSummary,
} from '@/lib/types';

/**
 * Project / version / message data access for the M1 endpoints (§3.2).
 *
 * Scope note: M1 computes the next version number as MAX(number) + 1 without a
 * row lock, exactly as the milestone card allows. The `SELECT … FOR UPDATE`
 * transaction required by §4.1.4 is M2 work and is deliberately NOT stubbed here.
 */

export const MAX_PROJECTS_PER_WORKSPACE = 15;

type ProjectRow = typeof projects.$inferSelect;
type VersionRow = typeof versions.$inferSelect;
type MessageRow = typeof messages.$inferSelect;

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toProjectSummary(row: ProjectRow, currentVersionNumber: number | null): ProjectSummary {
  return {
    id: row.id,
    title: row.title,
    mode: row.mode === 'team' ? 'team' : 'engineer',
    seedKey: row.seedKey,
    currentVersionId: row.currentVersionId,
    currentVersionNumber,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

function toVersionSummary(row: VersionRow): VersionSummary {
  return {
    id: row.id,
    number: row.number,
    source: row.source as VersionSource,
    label: row.label,
    prompt: row.prompt,
    createdAt: iso(row.createdAt),
    summary: row.summaryJson ?? {},
  };
}

function toChatMessage(row: MessageRow): ChatMessage {
  const events = Array.isArray(row.eventsJson) ? (row.eventsJson as RunEvent[]) : [];
  return {
    id: row.id,
    role: row.role === 'assistant' ? 'assistant' : row.role === 'system' ? 'system' : 'user',
    agent: row.agent,
    content: row.content,
    events,
    versionId: row.versionId,
    createdAt: iso(row.createdAt),
  };
}

export async function listProjects(workspaceId: string): Promise<ProjectSummary[]> {
  const db = getDb();
  const rows = await db
    .select({ project: projects, currentNumber: versions.number })
    .from(projects)
    .leftJoin(versions, eq(versions.id, projects.currentVersionId))
    .where(eq(projects.workspaceId, workspaceId))
    .orderBy(desc(projects.updatedAt));
  return rows.map((row) => toProjectSummary(row.project, row.currentNumber ?? null));
}

export async function countProjects(workspaceId: string): Promise<number> {
  const db = getDb();
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(projects)
    .where(eq(projects.workspaceId, workspaceId));
  return rows[0]?.count ?? 0;
}

/** Workspace-scoped lookup: a project id from another workspace is simply absent. */
async function findProjectRow(workspaceId: string, projectId: string): Promise<ProjectRow> {
  const db = getDb();
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
    .limit(1);
  const row = rows[0];
  if (!row) {
    throw new AppError('NOT_FOUND', 'Project not found in this workspace.');
  }
  return row;
}

export async function getProjectDetail(
  workspaceId: string,
  projectId: string,
): Promise<ProjectDetail> {
  const db = getDb();
  const project = await findProjectRow(workspaceId, projectId);

  const versionRows = await db
    .select()
    .from(versions)
    .where(eq(versions.projectId, projectId))
    .orderBy(asc(versions.number));

  const current =
    versionRows.find((row) => row.id === project.currentVersionId) ??
    versionRows[versionRows.length - 1] ??
    null;
  const previous = current
    ? (versionRows.find((row) => row.number === current.number - 1) ?? null)
    : null;

  const messageRows = await db
    .select()
    .from(messages)
    .where(eq(messages.projectId, projectId))
    .orderBy(asc(messages.createdAt), asc(messages.id));

  const diff: VersionDiff | null = current
    ? computeVersionDiff(
        previous ? { id: previous.id, number: previous.number } : null,
        previous ? previous.filesJson : null,
        { id: current.id, number: current.number },
        current.filesJson,
      )
    : null;

  return {
    project: toProjectSummary(project, current?.number ?? null),
    version: current ? toVersionSummary(current) : null,
    files: current ? current.filesJson : {},
    messages: messageRows.map(toChatMessage),
    versions: versionRows.map(toVersionSummary),
    diff,
  };
}

export type CreateProjectInput = {
  title: string;
  mode: ProjectMode;
};

export async function createProject(
  workspaceId: string,
  input: CreateProjectInput,
): Promise<ProjectDetail> {
  const db = getDb();
  const existing = await countProjects(workspaceId);
  if (existing >= MAX_PROJECTS_PER_WORKSPACE) {
    throw new AppError(
      'CONFLICT',
      `This workspace already holds the maximum of ${MAX_PROJECTS_PER_WORKSPACE} projects. Delete one first.`,
    );
  }

  const projectId = `p_${crypto.randomUUID()}`;
  const versionId = `${projectId}__v1`;

  await db.insert(projects).values({
    id: projectId,
    workspaceId,
    seedKey: null,
    title: input.title,
    mode: input.mode,
    currentVersionId: versionId,
  });
  await db.insert(versions).values({
    id: versionId,
    projectId,
    number: 1,
    source: 'seed',
    label: 'Initial scaffold',
    prompt: '',
    filesJson: STARTER_FILES,
    summaryJson: { added: Object.keys(STARTER_FILES), modified: [], removed: [] },
  });

  return getProjectDetail(workspaceId, projectId);
}

export async function deleteProject(workspaceId: string, projectId: string): Promise<void> {
  const db = getDb();
  const deleted = await db
    .delete(projects)
    .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
    .returning({ id: projects.id });
  if (deleted.length === 0) {
    throw new AppError('NOT_FOUND', 'Project not found in this workspace.');
  }
}

export type SaveFilesInput = {
  files: Record<string, string>;
  label?: string;
};

/**
 * Manual save -> `Version N+1 (source: "manual")` (blueprint v4.1 §3.2).
 * Files are already validated by the caller (`validateProjectFiles`).
 */
export async function saveManualVersion(
  workspaceId: string,
  projectId: string,
  input: SaveFilesInput,
): Promise<SaveFilesResponse> {
  const db = getDb();
  const project = await findProjectRow(workspaceId, projectId);

  const versionRows = await db
    .select()
    .from(versions)
    .where(eq(versions.projectId, projectId))
    .orderBy(asc(versions.number));
  const current =
    versionRows.find((row) => row.id === project.currentVersionId) ??
    versionRows[versionRows.length - 1] ??
    null;

  const nextNumber = (current?.number ?? 0) + 1;
  const versionId = `${projectId}__v${nextNumber}`;
  const diff = computeVersionDiff(
    current ? { id: current.id, number: current.number } : null,
    current ? current.filesJson : null,
    { id: versionId, number: nextNumber },
    input.files,
  );

  const summary = {
    added: diff.files.filter((file) => file.status === 'added').map((file) => file.path),
    modified: diff.files.filter((file) => file.status === 'modified').map((file) => file.path),
    removed: diff.files.filter((file) => file.status === 'removed').map((file) => file.path),
  };

  const [insertedVersion] = await db
    .insert(versions)
    .values({
      id: versionId,
      projectId,
      number: nextNumber,
      source: 'manual',
      label: input.label?.trim() || `Manual edit · Version ${nextNumber}`,
      prompt: '',
      filesJson: input.files,
      summaryJson: summary,
    })
    .returning();

  await db
    .update(projects)
    .set({ currentVersionId: versionId, updatedAt: new Date() })
    .where(eq(projects.id, projectId));

  return {
    version: toVersionSummary(insertedVersion as VersionRow),
    files: input.files,
    diff,
  };
}
