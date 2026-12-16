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

/** §7.2 #5: sliding-window run budget per (IP, workspace), one hour wide. */
export const runRateLimitPerHour = (): number => {
  const raw = Number(process.env.RUN_RATE_LIMIT_PER_HOUR ?? '20');
  return Number.isFinite(raw) && raw > 0 ? raw : 20;
};

/** Stage 1.5 §D6 / S15-08: sliding-window public remix budget per IP, one hour wide. */
export const publicRemixRateLimitPerHour = (): number => {
  const raw = Number(process.env.PUBLIC_REMIX_RATE_LIMIT_PER_HOUR ?? '20');
  return Number.isFinite(raw) && raw > 0 ? raw : 20;
};

/** §7.2 #6: consecutive failed `resolve` attempts before the signature circuit opens. */
export const resolveFailureThreshold = (): number => {
  const raw = Number(process.env.RESOLVE_FAILURE_THRESHOLD ?? '2');
  return Number.isFinite(raw) && raw > 0 ? raw : 2;
};

export const databaseUrl = (): string | undefined =>
  process.env.DATABASE_URL && process.env.DATABASE_URL.length > 0
    ? process.env.DATABASE_URL
    : undefined;

export const autoMigrateEnabled = (): boolean => process.env.AUTO_MIGRATE === '1';

/* -------------------------------------------------------------------------- */
/* Agent runtime selection (supplementary plan §1)                             */
/* -------------------------------------------------------------------------- */

export type AgentRuntimeName = 'mock' | 'direct' | 'external';

/**
 * `AGENT_RUNTIME` wins when it names a known runtime; otherwise the legacy
 * `MOCK_LLM` switch (`1` or `mock`) selects the deterministic runtime and
 * anything else falls through to the production `direct` runtime.
 */
export const agentRuntimeName = (): AgentRuntimeName => {
  const explicit = (process.env.AGENT_RUNTIME ?? '').trim().toLowerCase();
  if (explicit === 'mock' || explicit === 'direct' || explicit === 'external') return explicit;

  const mock = (process.env.MOCK_LLM ?? '').trim().toLowerCase();
  if (mock === '1' || mock === 'mock') return 'mock';
  return 'direct';
};

const positiveOr = (raw: string | undefined, fallback: number): number => {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

/** OpenAI-compatible channel (§5). Server-side only, never sent to the browser. */
export const llmBaseUrl = (): string => (process.env.LLM_BASE_URL ?? '').trim();
export const llmApiKey = (): string => (process.env.LLM_API_KEY ?? '').trim();
export const llmModel = (): string => (process.env.LLM_MODEL ?? '').trim();
/** Empty -> share LLM_MODEL (§5: "留空则共用"). */
export const llmPlannerModel = (): string =>
  (process.env.LLM_PLANNER_MODEL ?? '').trim() || llmModel();
export const llmCoderModel = (): string =>
  (process.env.LLM_CODER_MODEL ?? '').trim() || llmModel();
export const llmMaxTokens = (): number => positiveOr(process.env.LLM_MAX_TOKENS, 8192);
export const llmTemperature = (): number => {
  const value = Number(process.env.LLM_TEMPERATURE ?? '0.2');
  return Number.isFinite(value) && value >= 0 && value <= 2 ? value : 0.2;
};
export const llmTimeoutMs = (): number => positiveOr(process.env.LLM_TIMEOUT_MS, 90_000);

/** External agent protocol (§6). Server-side only. */
export const externalAgentUrl = (): string => (process.env.EXTERNAL_AGENT_URL ?? '').trim();
export const externalAgentToken = (): string => (process.env.EXTERNAL_AGENT_TOKEN ?? '').trim();

export const appPublicUrl = (): string => (process.env.APP_PUBLIC_URL ?? '').trim();
