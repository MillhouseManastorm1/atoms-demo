import { NextResponse } from 'next/server';

/**
 * Unified AppError contract (blueprint v4.1 §3.2):
 *   { "error": { "code": "RATE_LIMITED", "message": "...", "requestId": "..." } }
 */
export type AppErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'GLOBAL_DISABLED'
  | 'UPSTREAM_FAILED'
  | 'INTERNAL';

const DEFAULT_STATUS: Record<AppErrorCode, number> = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  GLOBAL_DISABLED: 503,
  UPSTREAM_FAILED: 502,
  INTERNAL: 500,
};

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: AppErrorCode, message: string, status?: number, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status ?? DEFAULT_STATUS[code] ?? 500;
    this.details = details;
  }

  toJSON(requestId: string) {
    return {
      error: {
        code: this.code,
        message: this.message,
        requestId,
        ...(this.details === undefined ? {} : { details: this.details }),
      },
    };
  }
}

export function errorResponse(err: unknown, requestId: string, headers?: HeadersInit): NextResponse {
  const appError =
    err instanceof AppError
      ? err
      : new AppError('INTERNAL', err instanceof Error ? err.message : 'Unexpected error');

  return NextResponse.json(appError.toJSON(requestId), {
    status: appError.status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Request-Id': requestId,
      ...(headers ?? {}),
    },
  });
}
