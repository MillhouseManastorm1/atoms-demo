import { NextResponse } from 'next/server';
import { z } from 'zod';
import { handle } from '@/lib/api';
import { requireWorkspaceId } from '@/lib/auth/workspace';
import { remixProject } from '@/lib/db/projects';
import { AppError } from '@/lib/errors';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

const RemixSchema = z.object({
  versionId: z.string().min(1).max(120).optional(),
  title: z.string().trim().max(120).optional(),
});

type RouteContext = { params: Promise<{ id: string }> };

/**
 * POST /api/projects/:id/remix — fork a snapshot into an independent project
 * (v4.1 P1). The new project gets its own id and `Version 1 (source: "remix")`
 * and starts with an empty conversation; the source project is only read.
 */
export const POST = handle(async (req: Request, ctx: RouteContext) => {
  const workspaceId = await requireWorkspaceId(req);
  const { id } = await ctx.params;

  const rawBody = await req.json().catch(() => undefined);
  const parsed = RemixSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    throw new AppError('BAD_REQUEST', 'invalid request body', 400, parsed.error.flatten());
  }

  const detail = await remixProject(workspaceId, id, {
    versionId: parsed.data.versionId,
    title: parsed.data.title,
  });

  return NextResponse.json(detail, { status: 201, headers: NO_STORE });
});
