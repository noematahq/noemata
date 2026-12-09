import type { AgentLoginRequired } from '@noemata/specs/api/agent/agent_events.ts';
import type { CodexRPC } from './codex_rpc.ts';

/** Codex account status and whether the model provider requires OpenAI authentication. */
interface CodexAccountStatus {
  account: object | null;
  requiresOpenaiAuth: boolean;
}

/**
 * Refreshes Codex's stored login and reports when OpenAI authentication is required.
 */
export async function codexLoginRequired(
  rpc: CodexRPC,
  signal: AbortSignal,
): Promise<AgentLoginRequired | null> {
  const status = await rpc.request<CodexAccountStatus>(
    'account/read',
    { refreshToken: true },
    signal,
  );
  return status.account === null && status.requiresOpenaiAuth
    ? { message: 'Codex is not signed in, or its login has expired and could not be refreshed.' }
    : null;
}
