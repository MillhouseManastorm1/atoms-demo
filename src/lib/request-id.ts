/**
 * Every /api/* response must carry X-Request-Id (blueprint v4.1 §3.2).
 * middleware.ts stamps it on the inbound request; this helper keeps route
 * handlers working even when invoked without the middleware (tests, direct).
 */
export function getRequestId(req: Request): string {
  const fromHeader = req.headers.get('x-request-id');
  if (fromHeader && fromHeader.trim().length > 0) return fromHeader.trim();
  return crypto.randomUUID();
}
