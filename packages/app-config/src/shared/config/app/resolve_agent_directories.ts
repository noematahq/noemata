import { AGENT_PROVIDERS } from '@noemata/specs/model/agent/agent_provider.ts';
import type { AgentsConfig } from './agents_config.ts';

/** Resolves each configured provider's working directory against the project. */
export function resolveAgentDirectories(
  agents: AgentsConfig,
  resolvePath: (path: string) => string,
): AgentsConfig {
  const resolved = { ...agents };
  const resolve = <P extends keyof AgentsConfig>(id: P) => {
    const agent = agents[id];
    if (agent?.cwd !== undefined) {
      resolved[id] = { ...agent, cwd: resolvePath(agent.cwd) };
    }
  };
  for (const { id } of AGENT_PROVIDERS) {
    resolve(id);
  }
  return resolved;
}
