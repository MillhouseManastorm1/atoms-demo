import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { workspaces } from '@/lib/db/schema';
import { AppError } from '@/lib/errors';

/**
 * Anonymous workspace auth (blueprint v4.1 §3.1 / §4.4).
 *
 * The browser only ever holds an opaque 32-byte random token inside an
 * HttpOnly cookie. The database stores its SHA-256 digest only, so a database
 * dump does not yield usable credentials and no request may name its own
 * workspace id. There is intentionally NO `x-workspace-id` code path.
 */

export const WORKSPACE_COOKIE = 'atoms_workspace_token';
export const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
/** base64url of 32 random bytes = 43 characters. */
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function generateWorkspaceToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function isWellFormedToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_RE.test(value);
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex < 0) continue;
    if (part.slice(0, eqIndex).trim() !== name) continue;
    const raw = part.slice(eqIndex + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

/** Resolves the workspace behind a request cookie. Returns null when absent/unknown. */
export async function resolveWorkspaceId(req: Request): Promise<string | null> {
  const token = readCookie(req, WORKSPACE_COOKIE);
  if (!isWellFormedToken(token)) return null;
  const db = getDb();
  const rows = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.tokenHash, hashToken(token)))
    .limit(1);
  return rows[0]?.id ?? null;
}

/** Same as resolveWorkspaceId but throws the unified AppError instead of null. */
export async function requireWorkspaceId(req: Request): Promise<string> {
  const workspaceId = await resolveWorkspaceId(req);
  if (!workspaceId) {
    throw new AppError(
      'UNAUTHORIZED',
      'No valid workspace session. POST /api/bootstrap to create one.',
    );
  }
  return workspaceId;
}

/** §4.4: cookie `secure` follows the forwarded protocol so plain-HTTP IP access still works. */
export function isSecureRequest(req: Request): boolean {
  const forwarded = req.headers.get('x-forwarded-proto');
  if (forwarded) return forwarded.split(',')[0]?.trim().toLowerCase() === 'https';
  return new URL(req.url).protocol === 'https:';
}

export type WorkspaceCookieOptions = {
  httpOnly: true;
  sameSite: 'lax';
  secure: boolean;
  path: '/';
  maxAge: number;
};

export function workspaceCookieOptions(req: Request): WorkspaceCookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(req),
    path: '/',
    maxAge: COOKIE_MAX_AGE_SECONDS,
  };
}

/**
 * Serialises the session cookie explicitly.
 *
 * Next's cookie helper lower-cases `SameSite=lax`; the contract (§3.2) asks for
 * the literal `SameSite=Lax`, and attribute values are case-insensitive either
 * way. Writing the header ourselves keeps the emitted flags exactly auditable
 * with `curl -i`, including the dynamic `Secure` (§4.4).
 */
export function serializeWorkspaceCookie(req: Request, token: string): string {
  const expires = new Date(Date.now() + COOKIE_MAX_AGE_SECONDS * 1000).toUTCString();
  const parts = [
    `${WORKSPACE_COOKIE}=${token}`,
    'Path=/',
    `Max-Age=${COOKIE_MAX_AGE_SECONDS}`,
    `Expires=${expires}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  return parts.join('; ');
}
