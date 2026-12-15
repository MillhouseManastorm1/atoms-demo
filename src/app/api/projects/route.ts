import { NextResponse } from 'next/server';
import { z } from 'zod';
import { handle } from '@/lib/api';
import { requireWorkspaceId } from '@/lib/auth/workspace';
import { createProject, listProjects, MAX_PROJECTS_PER_WORKSPACE } from '@/lib/db/projects';
import { AppError } from '@/lib/errors';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/** GET /api/projects — this workspace's projects, newest activity first. */
export const GET = handle(async (req: Request) => {
  const workspaceId = await requireWorkspaceId(req);
  const projects = await listProjects(workspaceId);
  return NextResponse.json(
    { projects, limit: MAX_PROJECTS_PER_WORKSPACE },
    { headers: NO_STORE },
  );
});

const CreateProjectSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  mode: z.enum(['engineer', 'team']).optional(),
});

/** POST /api/projects — create a project with a starter version (max 15 per workspace). */
export const POST = handle(async (req: Request) => {
  const workspaceId = await requireWorkspaceId(req);
  const rawBody = await req.json().catch(() => undefined);
  const parsed = CreateProjectSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    throw new AppError('BAD_REQUEST', 'invalid request body', 400, parsed.error.flatten());
  }

  const detail = await createProject(workspaceId, {
    title: parsed.data.title ?? 'Untitled project',
    mode: parsed.data.mode ?? 'engineer',
  });

  return NextResponse.json(detail, { status: 201, headers: NO_STORE });
});
