import {
  AGENT_PROVIDERS,
  type AgentProviderId,
} from '@noemata/specs/model/agent/agent_provider.ts';
import type { AgentsConfig } from '@noemata/app-config/config/app/agents_config.ts';
import { draftsOnDisk } from '@noemata/app-config/config/app/fs_config.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import { requiresLoopbackHost } from '../loopback_host_check.ts';

/** The enabled agent of one provider, with that provider's configuration type. */
export interface EnabledAgentFor<P extends AgentProviderId> {
  provider: P;
  config: NonNullable<AgentsConfig[P]>;
  projectDir: string;
  /**
   * The directory that an agent turn runs in. It is the agent's `cwd` when
   * that is set, and the project directory otherwise. The CLI resolves a
   * relative `cwd` against the project directory, so the path is absolute.
   */
  cwd: string;
}

/** An enabled agent; `provider` discriminates the configuration type. */
export type EnabledAgent = { [P in AgentProviderId]: EnabledAgentFor<P> }[AgentProviderId];

/** Returns the enabled agents in provider catalog order. */
function enabledAgents(
  { claude_code, codex, pi }: AgentsConfig,
  projectDir: string,
): EnabledAgent[] {
  const agents: { [P in AgentProviderId]: EnabledAgentFor<P> | null } = {
    claude_code: claude_code
      ? {
          provider: 'claude_code',
          config: claude_code,
          projectDir,
          cwd: claude_code.cwd ?? projectDir,
        }
      : null,
    pi: pi ? { provider: 'pi', config: pi, projectDir, cwd: pi.cwd ?? projectDir } : null,
    codex: codex
      ? { provider: 'codex', config: codex, projectDir, cwd: codex.cwd ?? projectDir }
      : null,
  };
  return AGENT_PROVIDERS.flatMap(({ id }) => agents[id] ?? []);
}

/**
 * Returns the configured provider when the workspace has an on-disk draft and
 * `requiresLoopbackHost` accepts the server config. An agent turn runs file and
 * shell tools on the server host, so a server that other machines can reach
 * offers no agent.
 */
export function resolveEnabledAgent(
  config: SingleTenantAppConfig,
  projectDir: string,
  provider?: AgentProviderId,
): EnabledAgent | null {
  if (!draftsOnDisk(config.fs) || !requiresLoopbackHost(config)) {
    return null;
  }
  return (
    enabledAgents(config.agents, projectDir).find(
      (agent) => provider === undefined || agent.provider === provider,
    ) ?? null
  );
}
