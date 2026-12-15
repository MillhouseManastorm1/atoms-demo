import { sql } from 'drizzle-orm';
import {
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';

/**
 * Blueprint v4.1 §3.1 — exactly four tables.
 * Only the schema lands in M0; no business queries are written yet.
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
  (table) => [unique('versions_project_id_number_key').on(table.projectId, table.number)],
);

export type Workspace = typeof workspaces.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Version = typeof versions.$inferSelect;
