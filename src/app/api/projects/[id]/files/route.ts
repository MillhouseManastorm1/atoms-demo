import { NextResponse } from 'next/server';
import { z } from 'zod';
import { handle } from '@/lib/api';
import { requireWorkspaceId } from '@/lib/auth/workspace';
import { saveManualVersion } from '@/lib/db/projects';
import { AppError } from '@/lib/errors';
import { validateProjectFiles } from '@/lib/files';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

const SaveSchema = z.object({
  files: z.record(z.string(), z.string()),
  label: z.string().trim().max(120).optional(),
});

type RouteContext = { params: Promise<{ id: string }> };

/**
 * POST /api/projects/:id/files — manual edit save (§3.2).
 *
 * Validates the whole snapshot with the same rules the model output must obey
 * (§4.1.3), then appends `Version N+1 (source: "manual")` and moves the project's
 * current pointer to it. The response carries the new version plus the real diff
 * against the previous one, so the client never has to recompute it.
 */
export const POST = handle(async (req: Request, ctx: RouteContext) => {
  const workspaceId = await requireWorkspaceId(req);
  const { id } = await ctx.params;

  const rawBody = await req.json().catch(() => undefined);
  const parsed = SaveSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError('BAD_REQUEST', 'invalid request body', 400, parsed.error.flatten());
  }

  const validation = validateProjectFiles(parsed.data.files);
  if (!validation.ok) {
    throw new AppError('BAD_REQUEST', validation.message);
  }

  const saved = await saveManualVersion(workspaceId, id, {
    files: validation.files,
    label: parsed.data.label,
  });

  return NextResponse.json(saved, { headers: NO_STORE });
});
