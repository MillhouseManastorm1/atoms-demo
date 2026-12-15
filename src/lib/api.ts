import { AppError, errorResponse } from '@/lib/errors';
import { getRequestId } from '@/lib/request-id';

/**
 * Route-handler wrapper enforcing the blueprint v4.1 §3.2 API contract:
 * every /api/* response carries X-Request-Id and every failure is rendered as
 * the unified AppError body `{ error: { code, message, requestId } }`.
 *
 * Implemented here instead of Next middleware so the application ships no edge
 * runtime bundle at all: the postgres.js driver is Node-only and must never be
 * pulled into an edge compilation pass.
 */
type Handler<C> = (req: Request, ctx: C) => Promise<Response>;

export function handle<C>(handler: Handler<C>): Handler<C> {
  return async (req: Request, ctx: C) => {
    const requestId = getRequestId(req);
    try {
      const response = await handler(req, ctx);
      if (!response.headers.has('X-Request-Id')) {
        response.headers.set('X-Request-Id', requestId);
      }
      return response;
    } catch (err) {
      if (!(err instanceof AppError)) {
        console.error(`[atoms] unhandled error requestId=${requestId}`, err);
      }
      return errorResponse(err, requestId);
    }
  };
}
