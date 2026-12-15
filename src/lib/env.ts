/**
 * Central env accessors. Nothing here may read a secret at import time,
 * so the module stays side-effect free for Next's build tracing.
 */

export const isMockMode = (): boolean => process.env.MOCK_LLM === '1';

export const mockRunDurationMs = (): number => {
  const raw = Number(process.env.MOCK_RUN_DURATION_MS ?? '16000');
  return Number.isFinite(raw) && raw > 0 ? raw : 16000;
};

/** Global cost kill-switch (blueprint v4.1 §4.4). */
export const isGlobalLlmEnabled = (): boolean =>
  (process.env.GLOBAL_LLM_ENABLED ?? '1') !== '0';

export const globalMaxConcurrentRuns = (): number => {
  const raw = Number(process.env.GLOBAL_MAX_CONCURRENT_RUNS ?? '4');
  return Number.isFinite(raw) && raw > 0 ? raw : 4;
};

export const globalDailyTokenLimit = (): number => {
  const raw = Number(process.env.GLOBAL_DAILY_TOKEN_LIMIT ?? '2000000');
  return Number.isFinite(raw) && raw > 0 ? raw : 2_000_000;
};

export const databaseUrl = (): string | undefined =>
  process.env.DATABASE_URL && process.env.DATABASE_URL.length > 0
    ? process.env.DATABASE_URL
    : undefined;

export const autoMigrateEnabled = (): boolean => process.env.AUTO_MIGRATE === '1';
