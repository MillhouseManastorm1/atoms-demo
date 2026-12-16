import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { resolveWorkspaceId, serializeWorkspaceCookie } from '@/lib/auth/workspace';
import { remixPublicPublication } from '@/lib/db/publications';
import { assertSameOrigin, extractClientIp, publicRemixGuard } from '@/lib/runtime/guard';
import type { PublicRemixResponse } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

type RouteContext = { params: Promise<{ slug: string }> };

/**
 * POST /api/public/publications/[slug]/remix (Stage 1.5 §D6 / S15-08).
 *
 * Anonymous-friendly write endpoint with layered abuse defenses:
 *   1. Same-origin CSRF check via `Origin` / `Referer` (403 on cross-site/missing);
 *   2. Per-IP sliding-window rate limit (20 requests/hour, 429 on excess);
 *   3. Only active (`is_active = true`) publications can be remixed (404 otherwise);
 *   4. Dual-branch workspace resolution:
 *        - valid cookie -> reuse existing workspace;
 *        - no/invalid cookie -> mint a 32-byte `HttpOnly; SameSite=Lax` cookie;
 *   5. Enforces `MAX_PROJECTS_PER_WORKSPACE = 15` (`409 CONFLICT` on full workspace);
 *   6. Deep-copies `live_version_id` files only — never leaks author messages/tokens.
 */
export const POST = handle(async (req: Request, ctx: RouteContext) => {
  // 1. CSRF check first so forged cross-site POSTs never burn IP quota or hit DB.
  assertSameOrigin(req);

  // 2. Sliding-window per-IP rate limit (default 20/hour).
  publicRemixGuard.consume(extractClientIp(req));

  const { slug } = await ctx.params;
  const existingWorkspaceId = await resolveWorkspaceId(req);

  const result = await remixPublicPublication(slug, { existingWorkspaceId });

  const body: PublicRemixResponse = {
    projectId: result.projectId,
    redirectUrl: result.redirectUrl,
  };

  const response = NextResponse.json(body, { status: 201, headers: NO_STORE });
  if (result.issuedToken) {
    response.headers.append('set-cookie', serializeWorkspaceCookie(req, result.issuedToken));
  }
  return response;
});
