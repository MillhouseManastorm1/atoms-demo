import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { generateWorkspaceToken, hashToken } from '@/lib/auth/workspace';
import { AppError } from '@/lib/errors';
import { isPublicSlug } from '@/lib/public/storage';
import type { PublicationSummary } from '@/lib/types';
import { getDb } from './client';
import { MAX_PROJECTS_PER_WORKSPACE } from './limits';
import { projects, publications, versions, workspaces } from './schema';

/**
 * Stage 1.5 §S15-05 — Publish / Update / Unpublish (blueprint §3.2, plan A2).
 *
 * Three frozen rules live here, and only here:
 *   1. the public slug is `randomBytes(12).toString('base64url')` — 16 URL-safe
 *      characters, drawn at most `SLUG_MAX_ATTEMPTS` times when the unique index
 *      rejects a draw;
 *   2. `publishProject()` runs inside ONE transaction that starts with
 *      `SELECT … FOR UPDATE` on the project row, so two concurrent publishes of
 *      the same project queue instead of racing, and the `live_version_id`
 *      switch is atomic with the ownership check;
 *   3. `unpublishProject()` is a SOFT delete: `is_active = false`, the slug and
 *      the row stay, so re-publishing restores the same public URL.
 *
 * The workspace predicate is part of every statement, so a project id from
 * another workspace is simply absent — the caller gets 404 and never learns that
 * the id exists.
 */

/** 16 characters: `randomBytes(12)` → 12 bytes → 16 base64url chars. */
export const SLUG_BYTES = 12;
export const SLUG_LENGTH = 16;
/** Frozen contract: a slug collision is retried at most 3 times. */
export const SLUG_MAX_ATTEMPTS = 3;

export function generateSlug(): string {
  return randomBytes(SLUG_BYTES).toString('base64url');
}

type PublicationRow = typeof publications.$inferSelect;
type LockedProjectRow = { id: string; title: string; current_version_id: string | null };
type LockedPublicationRow = { slug: string };
type LiveVersionRow = { number: number };

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/**
 * Row → wire. `liveVersionNumber` comes from the joined `versions` row: the
 * composite foreign key guarantees it exists, and both `/p/[slug]` (S15-06) and
 * the `Live · vN` badge (S15-07) are built from it.
 */
export function toPublicationSummary(
  row: PublicationRow,
  liveVersionNumber: number,
): PublicationSummary {
  return {
    slug: row.slug,
    liveVersionId: row.liveVersionId,
    liveVersionNumber,
    isActive: row.isActive,
    publishedAt: iso(row.publishedAt),
    updatedAt: iso(row.updatedAt),
    unpublishedAt: row.unpublishedAt === null ? null : iso(row.unpublishedAt),
  };
}

/**
 * A PostgreSQL unique violation on the slug index is the only retryable error
 * here. `23505` on any other index is a real bug and must surface untouched.
 *
 * postgres.js exposes the constraint name as `constraint` (and older builds as
 * `constraint_name`); drizzle rethrows the driver error as-is. An unnamed unique
 * violation is treated as retryable because, on a brand-new `publications` row,
 * the slug is the only unique key that this insert can collide on.
 */
export function isSlugCollision(err: unknown): boolean {
  if (err === null || typeof err !== 'object') return false;
  const { code, constraint, constraint_name: constraintName } = err as {
    code?: unknown;
    constraint?: unknown;
    constraint_name?: unknown;
  };
  if (code !== '23505') return false;
  const name =
    typeof constraint === 'string'
      ? constraint
      : typeof constraintName === 'string'
        ? constraintName
        : '';
  return name.length === 0 || name.includes('slug');
}

/**
 * Allocate the first slug the database accepts, drawing at most `maxAttempts`
 * times (frozen contract: ≤ 3).
 *
 * The reservation callback owns the storage detail (the SAVEPOINT dance, so a
 * rejected insert does not abort the surrounding transaction); this function owns
 * the policy, which is what the unit tests pin: retry on collision, never on any
 * other failure, and give up with `CONFLICT` after the last attempt.
 */
export async function allocateSlug<T>(
  reserve: (slug: string) => Promise<T>,
  makeSlug: () => string = generateSlug,
  maxAttempts: number = SLUG_MAX_ATTEMPTS,
): Promise<{ slug: string; value: T; attempts: number }> {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const slug = makeSlug();
    try {
      const value = await reserve(slug);
      return { slug, value, attempts: attempt };
    } catch (err) {
      if (!isSlugCollision(err)) throw err;
    }
  }
  throw new AppError(
    'CONFLICT',
    `Could not allocate a unique public link after ${maxAttempts} attempts.`,
    undefined,
    { attempts: maxAttempts },
  );
}

/**
 * The publication of one project, or `null` when it was never published.
 *
 * A soft-unpublished row is still returned (`isActive: false`) — the workspace
 * needs it to render `Publish` again for the same URL, and hiding it would make
 * the slug unreachable from the UI.
 */
export async function getPublication(
  workspaceId: string,
  projectId: string,
): Promise<PublicationSummary | null> {
  const db = getDb();
  const rows = await db
    .select({ publication: publications, liveNumber: versions.number })
    .from(publications)
    .innerJoin(
      versions,
      and(eq(versions.id, publications.liveVersionId), eq(versions.projectId, publications.projectId)),
    )
    .innerJoin(
      projects,
      and(eq(projects.id, publications.projectId), eq(projects.workspaceId, workspaceId)),
    )
    .where(eq(publications.projectId, projectId))
    .limit(1);
  const row = rows[0];
  return row ? toPublicationSummary(row.publication, row.liveNumber) : null;
}

/**
 * Everything `/p/[slug]` needs to render one published app, or `null` when the
 * slug names no active publication.
 *
 * This is the ONLY database read the public route performs, and its shape is part
 * of the §S15-06 contract:
 *
 *   - `is_active = true` is in the WHERE clause, so an unpublished (soft-deleted)
 *     publication is indistinguishable from one that never existed — both 404;
 *   - the files come from the JOINed `versions` row that `live_version_id` points
 *     at. The project's `current_version_id` is never selected, so a draft saved
 *     after the publish cannot leak onto the public page through this query even
 *     by mistake;
 *   - no workspace, message, run or project row is read: nothing here can carry
 *     the author's conversation, token or draft to a visitor.
 *
 * A malformed slug short-circuits to `null` instead of reaching PostgreSQL.
 */
export type PublicPageSnapshot = {
  slug: string;
  /** Mirrored on the publication at publish time — no workspace-scoped read. */
  title: string;
  liveVersionId: string;
  versionNumber: number;
  files: Record<string, string>;
  publishedAt: string;
  updatedAt: string;
};

export async function getPublicPageSnapshot(slug: string): Promise<PublicPageSnapshot | null> {
  if (!isPublicSlug(slug)) return null;

  const db = getDb();
  const rows = await db
    .select({
      slug: publications.slug,
      title: publications.title,
      liveVersionId: publications.liveVersionId,
      publishedAt: publications.publishedAt,
      updatedAt: publications.updatedAt,
      number: versions.number,
      files: versions.filesJson,
    })
    .from(publications)
    .innerJoin(
      versions,
      and(eq(versions.id, publications.liveVersionId), eq(versions.projectId, publications.projectId)),
    )
    .where(and(eq(publications.slug, slug), eq(publications.isActive, true)))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  return {
    slug: row.slug,
    title: row.title,
    liveVersionId: row.liveVersionId,
    versionNumber: row.number,
    files: row.files,
    publishedAt: iso(row.publishedAt),
    updatedAt: iso(row.updatedAt),
  };
}

export type PublishInput = {
  /** Defaults to the project's `current_version_id`. */
  versionId?: string;
};

/**
 * POST /api/projects/:id/publish — publish, or move the live pointer.
 *
 * Inside one transaction:
 *   1. `SELECT … FOR UPDATE` on the project row (workspace-scoped) — this is both
 *      the ownership check and the serialisation point: concurrent publishes of
 *      the same project cannot interleave, and a foreign project is a 404;
 *   2. the target version must belong to THIS project — another project's
 *      `versionId` is "not found in this project" (404, no existence leak). The
 *      composite FK `(project_id, live_version_id)` enforces the same rule natively
 *      as the second line of defence;
 *   3. an existing row is UPDATED in place: the `slug` is reused verbatim,
 *      `is_active` flips back to true and `unpublished_at` is cleared, so a link
 *      shared before an unpublish starts working again. `published_at` keeps its
 *      first value — it is the first-publication timestamp, not "last touched"
 *      (that is `updated_at`);
 *   4. a missing row is INSERTED with a freshly drawn 16-char slug, retried at
 *      most `SLUG_MAX_ATTEMPTS` times on a unique violation.
 */
export async function publishProject(
  workspaceId: string,
  projectId: string,
  input: PublishInput = {},
): Promise<PublicationSummary> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const lockedRows = (await tx.execute(
      sql`SELECT id, title, current_version_id FROM projects WHERE id = ${projectId} AND workspace_id = ${workspaceId} FOR UPDATE`,
    )) as unknown as LockedProjectRow[];
    const locked = lockedRows[0];
    if (!locked) {
      throw new AppError('NOT_FOUND', 'Project not found in this workspace.');
    }

    const targetVersionId = input.versionId ?? locked.current_version_id;
    if (!targetVersionId) {
      throw new AppError('CONFLICT', 'This project has no version to publish yet.');
    }

    const versionRows = await tx
      .select({ number: versions.number })
      .from(versions)
      .where(and(eq(versions.id, targetVersionId), eq(versions.projectId, projectId)))
      .limit(1);
    const target = versionRows[0];
    if (!target) {
      throw new AppError('NOT_FOUND', `Version ${targetVersionId} not found in this project.`);
    }

    const existingRows = (await tx.execute(
      sql`SELECT slug FROM publications WHERE project_id = ${projectId} FOR UPDATE`,
    )) as unknown as LockedPublicationRow[];
    const now = new Date();

    if (existingRows[0]) {
      const updated = await tx
        .update(publications)
        .set({
          liveVersionId: targetVersionId,
          // The project title is mirrored into the publication so `/p/[slug]`
          // never has to read a workspace-scoped row (§S15-06).
          title: locked.title,
          isActive: true,
          unpublishedAt: null,
          updatedAt: now,
        })
        .where(eq(publications.projectId, projectId))
        .returning();
      const row = updated[0];
      if (!row) {
        throw new AppError('INTERNAL', 'Publication row vanished while being updated.');
      }
      return toPublicationSummary(row, target.number);
    }

    const allocated = await allocateSlug(async (slug) => {
      // A rejected INSERT aborts the whole transaction in PostgreSQL, so each
      // attempt is wrapped in a savepoint: a slug collision rolls back only that
      // attempt, leaving the project row lock and the rest of the transaction
      // intact for the next draw.
      await tx.execute(sql`SAVEPOINT publications_slug_attempt`);
      try {
        const inserted = await tx
          .insert(publications)
          .values({
            projectId,
            slug,
            liveVersionId: targetVersionId,
            title: locked.title,
            isActive: true,
          })
          .returning();
        await tx.execute(sql`RELEASE SAVEPOINT publications_slug_attempt`);
        return inserted[0];
      } catch (err) {
        await tx.execute(sql`ROLLBACK TO SAVEPOINT publications_slug_attempt`);
        throw err;
      }
    });

    const row = allocated.value;
    if (!row) {
      throw new AppError('INTERNAL', 'Publication row was not returned by the insert.');
    }
    return toPublicationSummary(row, target.number);
  });
}

/**
 * DELETE /api/projects/:id/publish — soft unpublish.
 *
 * `is_active` flips to false, `unpublished_at` is stamped and `updated_at`
 * follows; the row and its `slug` stay in the table so the next publish restores
 * the exact public URL that may already be in someone's bookmarks (§D4).
 *
 * Repeating the call is harmless: it re-stamps `unpublished_at` and still reports
 * the same slug as inactive. A project that was never published has nothing to
 * unpublish and answers 404.
 */
export async function unpublishProject(
  workspaceId: string,
  projectId: string,
): Promise<PublicationSummary> {
  const db = getDb();

  return db.transaction(async (tx) => {
    const lockedRows = (await tx.execute(
      sql`SELECT id FROM projects WHERE id = ${projectId} AND workspace_id = ${workspaceId} FOR UPDATE`,
    )) as unknown as { id: string }[];
    if (!lockedRows[0]) {
      throw new AppError('NOT_FOUND', 'Project not found in this workspace.');
    }

    const existingRows = (await tx.execute(
      sql`SELECT slug FROM publications WHERE project_id = ${projectId} FOR UPDATE`,
    )) as unknown as LockedPublicationRow[];
    if (!existingRows[0]) {
      throw new AppError('NOT_FOUND', 'This project has no publication to unpublish.');
    }

    const now = new Date();
    const updated = await tx
      .update(publications)
      .set({ isActive: false, unpublishedAt: now, updatedAt: now })
      .where(eq(publications.projectId, projectId))
      .returning();
    const row = updated[0];
    if (!row) {
      throw new AppError('INTERNAL', 'Publication row vanished while being unpublished.');
    }

    const versionRows = await tx
      .select({ number: versions.number })
      .from(versions)
      .where(and(eq(versions.id, row.liveVersionId), eq(versions.projectId, projectId)))
      .limit(1);
    const live = versionRows[0] as LiveVersionRow | undefined;
    if (!live) {
      // The composite FK with ON DELETE RESTRICT makes this unreachable; a 500 is
      // truthful if it ever happens instead of reporting a fabricated v0.
      throw new AppError('INTERNAL', 'Published version row is missing for this project.');
    }

    return toPublicationSummary(row, live.number);
  });
}

/* -------------------------------------------------------------------------- */
/* Stage 1.5 §S15-08: Public Remix (dual-branch workspace + quota + isolation)*/
/* -------------------------------------------------------------------------- */

const REMIX_TITLE_MAX_LEN = 120;
const REMIX_TITLE_SUFFIX = ' (remix)';

/** Format `<title> (remix)` within the 120-char project title budget. */
export function formatRemixTitle(sourceTitle: string): string {
  const trimmed = sourceTitle.trim() || 'Untitled App';
  const maxBase = REMIX_TITLE_MAX_LEN - REMIX_TITLE_SUFFIX.length;
  const base = trimmed.length > maxBase ? trimmed.slice(0, maxBase).trimEnd() : trimmed;
  return `${base}${REMIX_TITLE_SUFFIX}`;
}

export type PublicRemixResult = {
  projectId: string;
  redirectUrl: string;
  workspaceId: string;
  /** Present ONLY when a brand-new anonymous workspace was created for this remix. */
  issuedToken: string | null;
};

/**
 * POST /api/public/publications/[slug]/remix (§D6 / S15-08).
 *
 * Security & isolation guarantees enforced here:
 *   1. only `is_active = true` publications can be remixed (inactive/unknown -> 404);
 *   2. deep-copies ONLY `live_version_id`'s `files_json` — never reads the author's
 *      messages, token, draft `current_version_id`, or private workspace;
 *   3. dual-branch workspace handling:
 *        - valid existing workspace -> lock workspace row, reuse it;
 *        - missing/unknown workspace -> mint a fresh 32-byte token & workspace;
 *   4. enforces `MAX_PROJECTS_PER_WORKSPACE = 15` under the workspace lock (`409 CONFLICT`);
 *   5. creates an independent project (`source: 'remix'`, title `... (remix)`,
 *      `remixOfProjectId`, zero messages) inside a single transaction.
 */
export async function remixPublicPublication(
  slug: string,
  options: { existingWorkspaceId: string | null },
): Promise<PublicRemixResult> {
  if (!isPublicSlug(slug)) {
    throw new AppError('NOT_FOUND', 'Published app not found.');
  }

  const db = getDb();

  return db.transaction(async (tx) => {
    const pubRows = await tx
      .select({
        projectId: publications.projectId,
        slug: publications.slug,
        title: publications.title,
        liveVersionId: publications.liveVersionId,
        versionNumber: versions.number,
        files: versions.filesJson,
      })
      .from(publications)
      .innerJoin(
        versions,
        and(eq(versions.id, publications.liveVersionId), eq(versions.projectId, publications.projectId)),
      )
      .where(and(eq(publications.slug, slug), eq(publications.isActive, true)))
      .limit(1);

    const pub = pubRows[0];
    if (!pub) {
      throw new AppError('NOT_FOUND', 'Published app not found.');
    }

    let workspaceId: string | null = null;
    let issuedToken: string | null = null;

    if (options.existingWorkspaceId) {
      const lockedWorkspace = (await tx.execute(
        sql`SELECT id FROM workspaces WHERE id = ${options.existingWorkspaceId} FOR UPDATE`,
      )) as unknown as { id: string }[];
      workspaceId = lockedWorkspace[0]?.id ?? null;
    }

    if (!workspaceId) {
      issuedToken = generateWorkspaceToken();
      const tokenHash = hashToken(issuedToken);
      const newWorkspaceId = `w_${randomUUID()}`;
      const inserted = await tx
        .insert(workspaces)
        .values({ id: newWorkspaceId, tokenHash })
        .returning({ id: workspaces.id });
      workspaceId = inserted[0]?.id ?? null;
      if (!workspaceId) {
        throw new AppError('INTERNAL', 'Could not create a workspace for this remix.');
      }
    }

    const countRows = (await tx.execute(
      sql`SELECT count(*)::int AS n FROM projects WHERE workspace_id = ${workspaceId}`,
    )) as unknown as { n: number }[];
    const existingCount = Number(countRows[0]?.n ?? 0);
    if (existingCount >= MAX_PROJECTS_PER_WORKSPACE) {
      throw new AppError(
        'CONFLICT',
        `This workspace already holds the maximum of ${MAX_PROJECTS_PER_WORKSPACE} projects. Delete one first.`,
      );
    }

    // Explicit deep copy of the live snapshot file map (no shared references).
    const clonedFiles: Record<string, string> = {};
    for (const [path, content] of Object.entries(pub.files)) {
      if (typeof content === 'string') clonedFiles[path] = content;
    }

    const remixId = `p_${randomUUID()}`;
    const remixVersionId = `${remixId}__v1`;
    const title = formatRemixTitle(pub.title);
    const label = `Remix of Version ${pub.versionNumber}`;

    await tx.insert(projects).values({
      id: remixId,
      workspaceId,
      seedKey: null,
      title,
      mode: 'engineer',
      currentVersionId: remixVersionId,
      remixOfProjectId: pub.projectId,
    });

    await tx.insert(versions).values({
      id: remixVersionId,
      projectId: remixId,
      number: 1,
      source: 'remix',
      label,
      prompt: '',
      filesJson: clonedFiles,
      summaryJson: { added: Object.keys(clonedFiles), modified: [], removed: [] },
    });

    // Zero messages by contract: never carry the author's conversation.
    return {
      projectId: remixId,
      redirectUrl: `/?p=${remixId}`,
      workspaceId,
      issuedToken,
    };
  });
}
