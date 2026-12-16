import type { AtomsDbResponse } from '@/lib/preview/bridge';
import type { DbRequest } from '@/lib/preview/bridge-guard';

/**
 * Tier 1 (T1-D1 / T1-D3 / T1-D6) — the parent half of the sandbox data channel.
 *
 * The generated app runs in an iframe with `connect-src 'none'` and no
 * `allow-same-origin`, so it cannot reach the host API itself (§T1-D1). Its only
 * way in is `window.atomsDb`, which posts a `db.request`; `guardBridgeMessage`
 * has already checked `source` + null `origin` + the Zod schema + the bridge
 * `token` by the time a request arrives here. This module is the step after the
 * guard: it turns one validated request into one real HTTP call and one
 * `db.response`.
 *
 * Two surfaces, one relay, one contract:
 *
 *   PreviewPane   → `/api/projects/<id>/data/…`                     scope preview
 *   PublicAppView → `/api/public/publications/<slug>/data/…`        scope public
 *
 * The domain is NOT a parameter the sandbox can influence (§T1-D3): it is fixed
 * by which component mounted the frame, and the answer is re-checked against it
 * — a reply that comes back carrying the other scope is refused rather than
 * handed to the app, so a wrong `apiBasePath` fails closed instead of leaking.
 *
 * The wire shape is the one T1-02 froze (`docs/evidence/tier1-02-README.md`
 * §Wire shape): a record travels as `{ id, collection, data, createdAt,
 * updatedAt }` and the app sees `{ id, ...data }`, because `data` is opaque app
 * data. Keeping that mapping here — and only here — is why both surfaces share
 * this file instead of each owning a copy that could drift.
 */

/** The one domain a surface may read and write (§T1-D3). */
export type DbBridgeScope = 'preview' | 'public';

export type DbBridgeTarget = {
  /**
   * Same-origin data API prefix, e.g. `/api/projects/<id>` or
   * `/api/public/publications/<slug>`. The ids are percent-encoded by the
   * caller; the relay only appends `/data/…` and refuses anything that is not
   * an `/api/` path.
   */
  apiBasePath: string;
  scope: DbBridgeScope;
};

export type DbBridgeOutcome =
  | { ok: true; data: unknown }
  | { ok: false; error: { code: string; message: string } };

/**
 * The sandbox gives up after `DB_REQUEST_TIMEOUT_MS` (10s, T1-D2). The relay
 * aborts a second earlier so the app receives a real error code instead of
 * racing the SDK's own timeout.
 */
export const DB_BRIDGE_TIMEOUT_MS = 9_000;

const JSON_HEADERS = { 'content-type': 'application/json' } as const;

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function malformed(message: string): DbBridgeOutcome {
  return { ok: false, error: { code: 'DB_MALFORMED_RESPONSE', message } };
}

/**
 * `{ id, collection, data, … }` → `{ id, ...data }`.
 *
 * Spelled out exactly as the T1-02 wire contract documents it. A record whose
 * `data` is not an object cannot be handed to the app: spreading it would put
 * the app's own fields somewhere they never asked for.
 */
function appRecord(value: unknown): Record<string, unknown> | null {
  const record = asObject(value);
  if (!record || typeof record.id !== 'string') return null;
  const data = asObject(record.data);
  if (!data) return null;
  return { id: record.id, ...data };
}

/** The URL one validated request maps to. Exported for the freeze test. */
export function dbRequestUrl(target: DbBridgeTarget, request: DbRequest): string {
  const collectionUrl = `${target.apiBasePath}/data/${encodeURIComponent(request.collection)}`;
  switch (request.op) {
    case 'list':
      // `limit` is already clamped to 1..100 by the Zod schema; leaving it out
      // lets the server apply its own default (§T1-D5: 50).
      return request.limit === undefined ? collectionUrl : `${collectionUrl}?limit=${request.limit}`;
    case 'create':
      return collectionUrl;
    case 'update':
    case 'remove':
      return `${collectionUrl}/${encodeURIComponent(request.id)}`;
  }
}

function requestInit(request: DbRequest): RequestInit {
  switch (request.op) {
    case 'list':
      return { method: 'GET' };
    case 'create':
      return { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ data: request.data }) };
    case 'update':
      return { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ data: request.data }) };
    case 'remove':
      return { method: 'DELETE' };
  }
}

/** Status → code, used only when the server did not send its own code. */
function fallbackCode(status: number): string {
  if (status === 400) return 'DB_INVALID_ARGS';
  if (status === 401 || status === 403) return 'DB_FORBIDDEN';
  if (status === 404) return 'DB_NOT_FOUND';
  if (status === 409) return 'DB_LIMIT';
  if (status === 413) return 'DB_TOO_LARGE';
  if (status === 429) return 'DB_RATE_LIMITED';
  return status >= 500 ? 'DB_SERVER_ERROR' : 'DB_ERROR';
}

/** The unified `{ error: { code, message } }` envelope every /api route sends. */
function apiError(status: number, body: unknown): { code: string; message: string } {
  const envelope = asObject(asObject(body)?.error);
  const code = typeof envelope?.code === 'string' && envelope.code ? envelope.code : fallbackCode(status);
  const message =
    typeof envelope?.message === 'string' && envelope.message
      ? envelope.message
      : `The data API answered ${status}`;
  return { code, message };
}

function readData(target: DbBridgeTarget, request: DbRequest, body: unknown): DbBridgeOutcome {
  const payload = asObject(body);
  if (!payload) return malformed('The data API answered with something that is not a JSON object');

  // §T1-D3 fail-closed: the server names the domain it served, and this surface
  // accepts exactly one. A reply from the other domain never reaches the app.
  if (payload.scope !== target.scope) {
    return {
      ok: false,
      error: {
        code: 'DB_SCOPE_MISMATCH',
        message: `The data API answered for scope "${String(payload.scope)}" while this surface may only use "${target.scope}"`,
      },
    };
  }

  switch (request.op) {
    case 'list': {
      if (!Array.isArray(payload.records)) return malformed('The data API answered without a records array');
      const records: Record<string, unknown>[] = [];
      for (const raw of payload.records) {
        const record = appRecord(raw);
        if (!record) return malformed('The data API answered with a malformed record');
        records.push(record);
      }
      return { ok: true, data: records };
    }
    case 'create':
    case 'update': {
      const record = appRecord(payload.record);
      if (!record) return malformed('The data API answered without the stored record');
      return { ok: true, data: record };
    }
    case 'remove': {
      const deleted = asObject(payload.deleted);
      if (!deleted || typeof deleted.id !== 'string') {
        return malformed('The data API answered without the deletion confirmation');
      }
      return {
        ok: true,
        data: {
          id: deleted.id,
          collection:
            typeof deleted.collection === 'string' ? deleted.collection : request.collection,
        },
      };
    }
  }
}

/**
 * One validated `db.request` → one real call → one outcome. Never throws: every
 * failure becomes `{ ok: false, error }` so the caller always has something to
 * post back and the app never has to wait out its own 10s timeout.
 */
export async function runDbRequest(
  target: DbBridgeTarget,
  request: DbRequest,
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<DbBridgeOutcome> {
  // Only a path may be fetched: an absolute URL here would let a caller point
  // the relay at another origin, which is the one thing §T1-D1 forbids.
  if (!target.apiBasePath.startsWith('/api/')) {
    return { ok: false, error: { code: 'DB_TARGET_INVALID', message: 'The data relay is not bound to an /api/ path' } };
  }

  let response: Response;
  try {
    response = await fetchImpl(dbRequestUrl(target, request), {
      ...requestInit(request),
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(DB_BRIDGE_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      ok: false,
      error: timedOut
        ? {
            code: 'DB_TIMEOUT',
            message: `The data API did not answer within ${DB_BRIDGE_TIMEOUT_MS}ms`,
          }
        : { code: 'DB_NETWORK', message: 'The data API could not be reached' },
    };
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) return { ok: false, error: apiError(response.status, body) };

  return readData(target, request, body);
}

/**
 * Builds the `db.response` the frame is waiting for. The frame accepts a reply
 * only from `parent` with its own token (see `buildBridgeScript`), so the token
 * and project id travel with every answer.
 */
export function dbResponse(params: {
  token: string;
  projectId: string;
  requestId: string;
  outcome: DbBridgeOutcome;
}): AtomsDbResponse {
  const base = {
    type: 'db.response' as const,
    token: params.token,
    projectId: params.projectId,
    requestId: params.requestId,
  };
  return params.outcome.ok
    ? { ...base, ok: true, data: params.outcome.data }
    : { ...base, ok: false, error: params.outcome.error };
}
