import { ts } from '@noemata/tinyschema';

/**
 * Coding agent providers supported by the server. `login` lists the inputs, in
 * order, that sign the agent in from a terminal. `checks_login` is `true` when
 * the server can check the login without a model request.
 */
export const AGENT_PROVIDERS = [
  {
    id: 'claude_code',
    label: 'Claude Code',
    executable: 'claude',
    login: ['claude auth login'],
    checks_login: false,
  },
  { id: 'pi', label: 'Pi', executable: 'pi', login: ['pi', '/login'], checks_login: true },
  { id: 'codex', label: 'Codex', executable: 'codex', login: ['codex login'], checks_login: true },
] as const;

export type AgentProviderId = (typeof AGENT_PROVIDERS)[number]['id'];

/** Returns the catalog entry of `id`. */
export function agentProvider(id: AgentProviderId): (typeof AGENT_PROVIDERS)[number] {
  const provider = AGENT_PROVIDERS.find((entry) => entry.id === id);
  if (!provider) {
    throw new Error(`Unknown agent provider ${id}`);
  }
  return provider;
}
export const agentProviderIdSchema = ts.exact<AgentProviderId>()(
  ts.string({ enum: ts.enum(...AGENT_PROVIDERS.map((provider) => provider.id)) }),
);
