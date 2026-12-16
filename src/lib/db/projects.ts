import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { computeVersionDiff } from '@/lib/diff';
import { AppError } from '@/lib/errors';
import { STARTER_FILES } from '@/lib/seed/fixtures';
import { getDb } from './client';
import { MAX_PROJECTS_PER_WORKSPACE } from './limits';
import { getPublication } from './publications';
import { messages, projects, publications, versions } from './schema';
import type {
  ChatMessage,
  MessageRole,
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
 * Project / version / message data access (§3.2).
 *
 * Every path that appends a version — M1 manual save, M2 AI run, M3 restore —
 * goes through `appendVersionInTx()`. It locks the project row (`SELECT … FOR
 * UPDATE`), derives `MAX(number) + 1` inside that lock and commits the version,
 * the project pointer and any messages in one transaction. The M1 version of this
 * file computed `current?.number + 1` without a lock, which is why a restore
 * could hand out a number twice; that code path no longer exists.
 */

export { MAX_PROJECTS_PER_WORKSPACE };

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

/** Human label when the caller does not supply one (§M1 manual, §M2 ai, §M3 restore/remix). */
function defaultVersionLabel(source: VersionSource, number: number): string {
  switch (source) {
    case 'ai':
      return `AI · Version ${number}`;
    case 'restore':
      return `Restore · Version ${number}`;
    case 'remix':
      return `Remix · Version ${number}`;
    case 'seed':
      return `Seed · Version ${number}`;
    default:
      return `Manual edit · Version ${number}`;
  }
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
    // A run writes the user turn and the assistant turn in ONE transaction, and
    // PostgreSQL's `now()` is the transaction start time — so both rows carry the
    // same `created_at` and the id tie-break is a random UUID, which could render
    // the reply above the request. Ties therefore resolve question-first.
    .orderBy(
      asc(messages.createdAt),
      sql`case when ${messages.role} = 'user' then 0 else 1 end`,
      asc(messages.id),
    );

  const diff: VersionDiff | null = current
    ? computeVersionDiff(
        previous ? { id: previous.id, number: previous.number } : null,
        previous ? previous.filesJson : null,
        { id: current.id, number: current.number },
        current.filesJson,
      )
    : null;

  const publication = await getPublication(workspaceId, projectId);

  return {
    project: toProjectSummary(project, current?.number ?? null),
    version: current ? toVersionSummary(current) : null,
    files: current ? current.filesJson : {},
    messages: messageRows.map(toChatMessage),
    versions: versionRows.map(toVersionSummary),
    diff,
    publication,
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
  await db.transaction(async (tx) => {
    const owned = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
      .limit(1);
    if (owned.length === 0) {
      throw new AppError('NOT_FOUND', 'Project not found in this workspace.');
    }
    // Remove any publication row explicitly before deleting the project so deletion
    // never depends on PostgreSQL's cascade-trigger firing order against the
    // composite FK `(project_id, live_version_id) ON DELETE RESTRICT` (S15-04 note).
    await tx.delete(publications).where(eq(publications.projectId, projectId));
    await tx
      .delete(projects)
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)));
  });
}

/**
 * Change the execution mode of one project (QA P0#3).
 *
 * The mode is what `POST /runs` reads to decide Engineer vs Team, so switching it
 * here is what keeps the header badge and the next run in agreement. Workspace
 * scoped exactly like every other lookup; a foreign id is a 404, never an update.
 */
export async function setProjectMode(
  workspaceId: string,
  projectId: string,
  mode: ProjectMode,
): Promise<void> {
  const db = getDb();
  const updated = await db
    .update(projects)
    .set({ mode, updatedAt: new Date() })
    .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
    .returning({ id: projects.id });
  if (updated.length === 0) {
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
  const appended = await appendVersionInTx(workspaceId, projectId, {
    files: input.files,
    source: 'manual',
    label: input.label?.trim() || undefined,
    prompt: '',
  });
  return { version: appended.version, files: appended.files, diff: appended.diff };
}

/* -------------------------------------------------------------------------- */
/* Restore / Remix (§6-M3 / P1)                                                */
/* -------------------------------------------------------------------------- */

export type VersionSnapshot = {
  version: VersionSummary;
  files: Record<string, string>;
};

/** One stored snapshot, scoped so a foreign project's version id is simply absent. */
export async function getVersionSnapshot(
  workspaceId: string,
  projectId: string,
  versionId: string,
): Promise<VersionSnapshot> {
  const db = getDb();
  const project = await findProjectRow(workspaceId, projectId);
  const rows = await db
    .select()
    .from(versions)
    .where(and(eq(versions.id, versionId), eq(versions.projectId, project.id)))
    .limit(1);
  const row = rows[0];
  if (!row) {
    throw new AppError('NOT_FOUND', 'Version not found in this project.');
  }
  return { version: toVersionSummary(row), files: row.filesJson };
}

export type RestoreResult = AppendVersionResult & {
  /** The snapshot that was copied; still stored, still reachable. */
  restoredFrom: { id: string; number: number };
};

/**
 * Append-only restore (v4.1 P1 row): the target snapshot is COPIED into
 * `Version N+1 (source: "restore")`. Nothing is renumbered, rewritten or
 * deleted, so the history stays complete — and because the append goes through
 * `appendVersionInTx()`, the number comes from `COALESCE(MAX(number),0)+1`
 * under the project row lock instead of `current.number + 1` (which would have
 * handed out an existing number after any earlier restore).
 */
export async function restoreVersion(
  workspaceId: string,
  projectId: string,
  versionId: string,
): Promise<RestoreResult> {
  const snapshot = await getVersionSnapshot(workspaceId, projectId, versionId);
  const label = `Restored from Version ${snapshot.version.number}`;

  const appended = await appendVersionInTx(workspaceId, projectId, {
    files: snapshot.files,
    source: 'restore',
    label,
    prompt: '',
    messages: ({ id, number }) => [
      {
        role: 'system',
        agent: null,
        content: `Restored Version ${snapshot.version.number} as Version ${number}. Every earlier version is still stored: the chain is append-only.`,
        events: [{ type: 'version.created', versionId: id, number, source: 'restore', label }],
        linkToVersion: true,
      },
    ],
  });

  return { ...appended, restoredFrom: { id: snapshot.version.id, number: snapshot.version.number } };
}

export type RemixInput = {
  /** Snapshot to fork; defaults to the project's current version. */
  versionId?: string;
  title?: string;
};

/**
 * Remix (v4.1 P1 row): fork a snapshot into a NEW project.
 *
 * The clone gets its own project id and its own version 1 (`source: "remix"`) and
 * carries no message history at all, so the copied context cannot leak back into
 * the original conversation. The source project is only read here — not a single
 * row of it is updated, which is what "修改新项目不影响原项目" rests on.
 */
export async function remixProject(
  workspaceId: string,
  projectId: string,
  input: RemixInput = {},
): Promise<ProjectDetail> {
  const db = getDb();
  const source = await findProjectRow(workspaceId, projectId);

  const existing = await countProjects(workspaceId);
  if (existing >= MAX_PROJECTS_PER_WORKSPACE) {
    throw new AppError(
      'CONFLICT',
      `This workspace already holds the maximum of ${MAX_PROJECTS_PER_WORKSPACE} projects. Delete one first.`,
    );
  }

  const targetVersionId = input.versionId ?? source.currentVersionId;
  if (!targetVersionId) {
    throw new AppError('CONFLICT', 'This project has no version to remix yet.');
  }
  const snapshot = await getVersionSnapshot(workspaceId, projectId, targetVersionId);

  const remixId = `p_${crypto.randomUUID()}`;
  const remixVersionId = `${remixId}__v1`;
  const title = (input.title?.trim() || `${source.title} (remix)`).slice(0, 120);
  const label = `Remix of Version ${snapshot.version.number}`;

  await db.transaction(async (tx) => {
    await tx.insert(projects).values({
      id: remixId,
      workspaceId,
      seedKey: null,
      title,
      mode: source.mode,
      currentVersionId: remixVersionId,
      remixOfProjectId: projectId,
    });
    await tx.insert(versions).values({
      id: remixVersionId,
      projectId: remixId,
      number: 1,
      source: 'remix',
      label,
      prompt: '',
      filesJson: snapshot.files,
      summaryJson: { added: Object.keys(snapshot.files), modified: [], removed: [] },
    });
    // No messages by design: the remix starts with a clean conversation.
  });

  return getProjectDetail(workspaceId, remixId);
}

/* -------------------------------------------------------------------------- */
/* Atomic append (§7.1)                                                        */
/* -------------------------------------------------------------------------- */

export type AppendMessageInput = {
  role: MessageRole;
  agent?: string | null;
  content: string;
  events?: RunEvent[];
  /** false keeps the message unlinked from the version created here. */
  linkToVersion?: boolean;
};

export type AppendVersionInput = {
  files: Record<string, string>;
  source: VersionSource;
  label?: string;
  prompt?: string;
  /**
   * Written in the same transaction as the version. A function receives the
   * committed version so an event list can carry the real `version.created`
   * card without guessing the number before the row lock is taken.
   */
  messages?:
    | AppendMessageInput[]
    | ((version: { id: string; number: number }) => AppendMessageInput[]);
};

export type AppendVersionResult = {
  version: VersionSummary;
  files: Record<string, string>;
  diff: VersionDiff;
};

type LockedProjectRow = { id: string; current_version_id: string | null };
type MaxNumberRow = { max_num: number };

/**
 * The single writer of project versions (§4.1.4 / §7.1).
 *
 * Manual save, AI generation and Restore all funnel through here so there is
 * exactly one place where a version number is allocated. Inside the transaction:
 *   1. `SELECT … FOR UPDATE` on the project row — concurrent writers of the same
 *      project queue here instead of racing;
 *   2. `COALESCE(MAX(number), 0) + 1` — correct even after a Restore moved the
 *      current pointer backwards, which is what `current?.number + 1` got wrong;
 *   3. version insert + `current_version_id` update (+ messages) commit together,
 *      so `version.created` can only ever be emitted for a durable row.
 */
export async function appendVersionInTx(
  workspaceId: string,
  projectId: string,
  input: AppendVersionInput,
): Promise<AppendVersionResult> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const lockedRows = (await tx.execute(
      sql`SELECT id, current_version_id FROM projects WHERE id = ${projectId} AND workspace_id = ${workspaceId} FOR UPDATE`,
    )) as unknown as LockedProjectRow[];
    const locked = lockedRows[0];
    if (!locked) {
      throw new AppError('NOT_FOUND', 'Project not found in this workspace.');
    }

    const maxRows = (await tx.execute(
      sql`SELECT COALESCE(MAX(number), 0)::int AS max_num FROM versions WHERE project_id = ${projectId}`,
    )) as unknown as MaxNumberRow[];
    const nextNumber = Number(maxRows[0]?.max_num ?? 0) + 1;
    const versionId = `${projectId}__v${nextNumber}`;

    const currentRows = locked.current_version_id
      ? await tx.select().from(versions).where(eq(versions.id, locked.current_version_id)).limit(1)
      : [];
    const current = currentRows[0] ?? null;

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

    const label = input.label ?? defaultVersionLabel(input.source, nextNumber);

    const [insertedVersion] = await tx
      .insert(versions)
      .values({
        id: versionId,
        projectId,
        number: nextNumber,
        source: input.source,
        label,
        prompt: input.prompt ?? '',
        filesJson: input.files,
        summaryJson: summary,
      })
      .returning();

    await tx
      .update(projects)
      .set({ currentVersionId: versionId, updatedAt: new Date() })
      .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)));

    const messageRows =
      typeof input.messages === 'function'
        ? input.messages({ id: versionId, number: nextNumber })
        : (input.messages ?? []);

    if (messageRows.length > 0) {
      await tx.insert(messages).values(
        messageRows.map((message) => ({
          id: `m_${crypto.randomUUID()}`,
          projectId,
          role: message.role,
          agent: message.agent ?? null,
          content: message.content,
          eventsJson: (message.events ?? []) as unknown[],
          versionId: message.linkToVersion === false ? null : versionId,
        })),
      );
    }

    return {
      version: toVersionSummary(insertedVersion as VersionRow),
      files: input.files,
      diff,
    };
  });
}

/**
 * Message-only append. Used when a run produces no version (Mike answered a
 * question instead of changing files) so the exchange is still part of history.
 */
export async function appendMessages(
  projectId: string,
  rows: AppendMessageInput[],
  versionId: string | null = null,
): Promise<void> {
  if (rows.length === 0) return;
  const db = getDb();
  await db.insert(messages).values(
    rows.map((message) => ({
      id: `m_${crypto.randomUUID()}`,
      projectId,
      role: message.role,
      agent: message.agent ?? null,
      content: message.content,
      eventsJson: (message.events ?? []) as unknown[],
      versionId,
    })),
  );
  await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
}
