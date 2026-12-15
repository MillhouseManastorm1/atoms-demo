import { and, eq, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { messages, projects, versions } from '@/lib/db/schema';
import { validateProjectFiles } from '@/lib/files';
import { SEED_PROJECTS } from './fixtures';

/**
 * Idempotent seed initialisation (blueprint v4.1 §3.2 POST /api/bootstrap).
 *
 * Every insert carries an explicit deterministic id and `ON CONFLICT DO NOTHING`,
 * so calling bootstrap any number of times — or from two tabs at once — can never
 * duplicate a seed project, version or message.
 */

export type SeedInitResult = {
  projectIds: string[];
  /** Number of seed project rows this call actually inserted (0 on a repeat). */
  created: number;
};

/** Deterministic per (workspace, seedKey): stable across re-bootstraps. */
function seedProjectId(workspaceId: string, seedKey: string): string {
  const workspace = workspaceId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);
  const key = seedKey.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  return `p_${workspace}_${key}`;
}

export async function ensureSeedProjects(workspaceId: string): Promise<SeedInitResult> {
  const db = getDb();
  const projectIds: string[] = [];
  let created = 0;

  for (const seed of SEED_PROJECTS) {
    // Fixtures obey exactly the rules a user's manual save obeys. If a fixture
    // ever drifts from them, bootstrap fails loudly instead of shipping junk.
    for (const version of seed.versions) {
      const check = validateProjectFiles(version.files);
      if (!check.ok) {
        throw new Error(`seed ${seed.seedKey} v${version.number} is invalid: ${check.message}`);
      }
    }

    const desiredId = seedProjectId(workspaceId, seed.seedKey);
    const inserted = await db
      .insert(projects)
      .values({
        id: desiredId,
        workspaceId,
        seedKey: seed.seedKey,
        title: seed.title,
        mode: seed.mode,
      })
      .onConflictDoNothing()
      .returning({ id: projects.id });
    if (inserted.length > 0) created += 1;

    let projectId = inserted[0]?.id;
    if (!projectId) {
      const existing = await db
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.workspaceId, workspaceId), eq(projects.seedKey, seed.seedKey)))
        .limit(1);
      projectId = existing[0]?.id;
    }
    if (!projectId) throw new Error(`seed ${seed.seedKey} could not be created or resolved`);
    projectIds.push(projectId);

    let lastVersionId: string | null = null;
    for (const version of seed.versions) {
      const versionId = `${projectId}__v${version.number}`;
      await db
        .insert(versions)
        .values({
          id: versionId,
          projectId,
          number: version.number,
          source: version.source,
          label: version.label,
          prompt: version.prompt,
          filesJson: version.files,
          summaryJson: version.summary,
        })
        .onConflictDoNothing({ target: [versions.projectId, versions.number] });
      lastVersionId = versionId;
    }

    let messageIndex = 0;
    for (const message of seed.messages) {
      messageIndex += 1;
      await db
        .insert(messages)
        .values({
          id: `${projectId}__m${messageIndex}`,
          projectId,
          role: message.role,
          agent: message.agent,
          content: message.content,
          eventsJson: message.events,
          versionId:
            message.versionNumber === null ? null : `${projectId}__v${message.versionNumber}`,
        })
        .onConflictDoNothing();
    }

    if (lastVersionId) {
      // COALESCE only fills a NULL pointer: a later user save is never clobbered
      // by a repeat bootstrap.
      await db
        .update(projects)
        .set({ currentVersionId: sql`coalesce(${projects.currentVersionId}, ${lastVersionId})` })
        .where(eq(projects.id, projectId));
    }
  }

  return { projectIds, created };
}
