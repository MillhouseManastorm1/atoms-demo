import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { requireWorkspaceId } from '@/lib/auth/workspace';
import { getProjectDetail } from '@/lib/db/projects';
import { AppError } from '@/lib/errors';
import { buildSourceExportZip, contentDispositionHeader } from '@/lib/export/zip';
import { getRequestId } from '@/lib/request-id';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

/**
 * GET /api/projects/:id/export (Stage 1.5 §D7 / S15-09).
 *
 * Workspace-scoped Source Export of the project's **current draft version**:
 *   - cross-workspace / unknown project id -> 404 (via `getProjectDetail`);
 *   - ZIP root contains every file of the current draft + auto-generated `README.txt`;
 *   - `Content-Disposition` carries a strict ASCII filename `<safe-slug>-v<N>.zip`.
 */
export const GET = handle(async (req: Request, ctx: RouteContext) => {
  const workspaceId = await requireWorkspaceId(req);
  const { id } = await ctx.params;
  const requestId = getRequestId(req);

  const detail = await getProjectDetail(workspaceId, id);
  if (!detail.version) {
    throw new AppError('CONFLICT', 'This project has no saved version to export yet.');
  }

  const archive = buildSourceExportZip({
    title: detail.project.title,
    versionNumber: detail.version.number,
    files: detail.files,
  });

  return new NextResponse(Buffer.from(archive.bytes), {
    status: 200,
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': contentDispositionHeader(archive.filename),
      'Content-Length': String(archive.bytes.byteLength),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Request-Id': requestId,
    },
  });
});
