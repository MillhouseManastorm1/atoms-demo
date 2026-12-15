import { eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import {
  generateWorkspaceToken,
  hashToken,
  resolveWorkspaceId,
  serializeWorkspaceCookie,
} from '@/lib/auth/workspace';
import { getDb } from '@/lib/db/client';
import { listProjects } from '@/lib/db/projects';
import { workspaces } from '@/lib/db/schema';
import { AppError } from '@/lib/errors';
import { ensureSeedProjects } from '@/lib/seed';
import { DEFAULT_SEED_KEY } from '@/lib/seed/fixtures';
import type { BootstrapResponse } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * POST /api/bootstrap (blueprint v4.1 §3.2) — idempotent anonymous workspace.
 *
 * - No valid cookie  -> mint a 32-byte random token, store only its SHA-256,
 *                       return the raw token exclusively as an HttpOnly cookie.
 * - Valid cookie      -> reuse that workspace; nothing is re-created.
 * - Always           -> `ON CONFLICT DO NOTHING` seed of the two fixture projects.
 *
 * The response never echoes the token in the body and no request may name its
 * own workspace id: the cookie is the only credential.
 */
export const POST = handle(async (req: Request) => {
  const db = getDb();

  let workspaceId = await resolveWorkspaceId(req);
  let issuedToken: string | null = null;

  if (!workspaceId) {
    issuedToken = generateWorkspaceToken();
    const tokenHash = hashToken(issuedToken);
    const inserted = await db
      .insert(workspaces)
      .values({ id: `w_${crypto.randomUUID()}`, tokenHash })
      .onConflictDoNothing()
      .returning({ id: workspaces.id });
    workspaceId = inserted[0]?.id ?? null;

    if (!workspaceId) {
      // Digest collision is astronomically unlikely; resolve instead of failing.
      const rows = await db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.tokenHash, tokenHash))
        .limit(1);
      workspaceId = rows[0]?.id ?? null;
    }
    if (!workspaceId) throw new AppError('INTERNAL', 'Could not create a workspace.');
  }

  const seed = await ensureSeedProjects(workspaceId);
  const projectList = await listProjects(workspaceId);
  // Default view: the curated showcase seed, not the deliberately broken one.
  const activeProjectId =
    projectList.find((project) => project.seedKey === DEFAULT_SEED_KEY)?.id ??
    projectList[0]?.id ??
    null;

  const body: BootstrapResponse = {
    workspaceId,
    issuedToken: issuedToken !== null,
    seeded: seed.created > 0,
    projects: projectList,
    activeProjectId,
  };

  const response = NextResponse.json(body, {
    headers: { 'Cache-Control': 'no-store' },
  });
  if (issuedToken) {
    // Explicit serialisation: HttpOnly + SameSite=Lax (+ Secure behind HTTPS).
    response.headers.append('set-cookie', serializeWorkspaceCookie(req, issuedToken));
  }
  return response;
});
