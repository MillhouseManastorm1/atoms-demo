import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';

/**
 * Blueprint v4.1 §3.1 — four tables, plus the Stage 1.5 §S15-04 `publications`
 * side table. Only the schema lands here; no business queries are written yet.
 */

export const workspaces = pgTable('workspaces', {
  id: text('id').primaryKey(),
  // SHA-256 of the server-side high-entropy token. The plain token only ever
  // lives in an HttpOnly cookie (M1), never as a client-supplied id.
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const projects = pgTable(
  'projects',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    // Only seed projects carry a seed_key; the composite unique keeps seed
    // initialisation idempotent under concurrency.
    seedKey: text('seed_key'),
    title: text('title').notNull(),
    // 'engineer' | 'team'
    mode: text('mode').notNull().default('engineer'),
    currentVersionId: text('current_version_id'),
    remixOfProjectId: text('remix_of_project_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('projects_workspace_id_seed_key_key').on(table.workspaceId, table.seedKey)],
);

export const messages = pgTable('messages', {
  id: text('id').primaryKey(),
  projectId: text('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  // 'user' | 'assistant' | 'system'
  role: text('role').notNull(),
  // 'Mike' | 'Alex' | NULL
  agent: text('agent'),
  content: text('content').notNull(),
  // Real step-card events, replayed on refresh.
  eventsJson: jsonb('events_json')
    .$type<unknown[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  versionId: text('version_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const versions = pgTable(
  'versions',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    // Strictly monotonic per project, append-only.
    number: integer('number').notNull(),
    // 'ai' | 'manual' | 'restore' | 'remix' | 'seed'
    source: text('source').notNull().default('ai'),
    label: text('label').notNull(),
    prompt: text('prompt').notNull().default(''),
    // Immutable full snapshot: Record<string, string>.
    filesJson: jsonb('files_json').$type<Record<string, string>>().notNull(),
    // Added / modified / deleted file statistics.
    summaryJson: jsonb('summary_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('versions_project_id_number_key').on(table.projectId, table.number),
    // Referenced by publications(project_id, live_version_id) — a version id is
    // only meaningful together with its owning project, so the live pointer is
    // pinned by a composite key and can never point at another project's version.
    unique('versions_project_id_id_key').on(table.projectId, table.id),
  ],
);

/**
 * Stage 1.5 §S15-04 — the publish side of a project (blueprint v4.1 §3.2).
 *
 * One row per project (`project_id` is the primary key, i.e. UNIQUE by
 * construction), so publishing is an upsert on that column and unpublishing is a
 * soft delete that keeps the `slug` alive for the next re-publish.
 *
 * The load-bearing constraint is the composite foreign key: the live pointer is
 * `(project_id, live_version_id)` against `versions(project_id, id)`, ON DELETE
 * RESTRICT. A plain `REFERENCES versions(id)` would accept a version id that
 * belongs to a different project; the pair makes that impossible in PostgreSQL
 * itself, not only in application code.
 */
export const publications = pgTable(
  'publications',
  {
    projectId: text('project_id')
      .primaryKey()
      .references(() => projects.id, { onDelete: 'cascade' }),
    // 16 characters = randomBytes(12).toString('base64url'); the public URL key.
    slug: text('slug').notNull().unique(),
    liveVersionId: text('live_version_id').notNull(),
    title: text('title').notNull(),
    // Soft delete: unpublish flips this to false and keeps the slug.
    isActive: boolean('is_active').notNull().default(true),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    unpublishedAt: timestamp('unpublished_at', { withTimezone: true }),
  },
  (table) => [
    // Explicitly named and short on purpose: the drizzle default name for this
    // pair is longer than PostgreSQL's 63-character identifier limit and would be
    // silently truncated in both the catalogue and any error message.
    foreignKey({
      columns: [table.projectId, table.liveVersionId],
      foreignColumns: [versions.projectId, versions.id],
      name: 'publications_project_live_version_fkey',
    }).onDelete('restrict'),
    check('publications_slug_length_check', sql`char_length("slug") = 16`),
  ],
);

export type Workspace = typeof workspaces.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Version = typeof versions.$inferSelect;
export type Publication = typeof publications.$inferSelect;
