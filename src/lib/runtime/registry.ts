import { agentRuntimeName, type AgentRuntimeName } from '@/lib/env';
import { DirectLlmRuntime } from './direct-llm';
import { ExternalHttpRuntime } from './external-http';
import { MockRuntime } from './mock';
import type { AgentRuntime } from './types';

/**
 * Runtime registry (supplementary plan §1).
 *
 * The control plane asks for "the runtime" and gets one; it never names a model,
 * a provider or a framework. Selection is `AGENT_RUNTIME`, with the legacy
 * `MOCK_LLM=1|mock` switch folded in by `agentRuntimeName()`.
 *
 * Instances are cached per process: they are stateless, so rebuilding them on
 * every request would only churn garbage.
 */

const instances = new Map<AgentRuntimeName, AgentRuntime>();

function create(name: AgentRuntimeName): AgentRuntime {
  switch (name) {
    case 'mock':
      return new MockRuntime();
    case 'external':
      return new ExternalHttpRuntime();
    case 'direct':
    default:
      return new DirectLlmRuntime();
  }
}

export function getRuntime(name: AgentRuntimeName = agentRuntimeName()): AgentRuntime {
  const existing = instances.get(name);
  if (existing) return existing;
  const created = create(name);
  instances.set(name, created);
  return created;
}

/** Resolves the runtime the current environment asks for. */
export function resolveRuntime(): AgentRuntime {
  return getRuntime(agentRuntimeName());
}

/** Test hook: drop cached instances so env changes take effect. */
export function resetRuntimeCache(): void {
  instances.clear();
}
