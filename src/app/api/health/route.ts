import { NextResponse } from 'next/server';
import { handle } from '@/lib/api';
import { checkDb } from '@/lib/db/health';
import {
  agentRuntimeName,
  globalDailyTokenLimit,
  globalMaxConcurrentRuns,
  isGlobalLlmEnabled,
  isMockMode,
} from '@/lib/env';
import { getRequestId } from '@/lib/request-id';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * GET /api/health (blueprint v4.1 §3.2)
 * Service status + real PostgreSQL connectivity + current mode (mock/live).
 * Always answers JSON with an X-Request-Id header; 503 when the database is down.
 */
export const GET = handle(async (req: Request) => {
  const requestId = getRequestId(req);
  const db = await checkDb();
  const mode = isMockMode() ? 'mock' : 'live';

  const body = {
    status: db.ok ? 'ok' : 'degraded',
    service: 'atoms-demo',
    version: process.env.APP_VERSION ?? '0.1.0-m0',
    mode,
    /** Which AgentRuntime the run route will use (supplementary plan §1). */
    agentRuntime: agentRuntimeName(),
    mockLlm: isMockMode(),
    db: {
      driver: 'postgres.js',
      ok: db.ok,
      latencyMs: db.latencyMs,
      tables: db.tables,
      error: db.error,
    },
    guardrails: {
      llmEnabled: isGlobalLlmEnabled(),
      maxConcurrentRuns: globalMaxConcurrentRuns(),
      dailyTokenLimit: globalDailyTokenLimit(),
    },
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    requestId,
  };

  return NextResponse.json(body, {
    status: db.ok ? 200 : 503,
    headers: {
      'X-Request-Id': requestId,
      'X-Agent-Runtime': agentRuntimeName(),
      'Cache-Control': 'no-store',
    },
  });
});
