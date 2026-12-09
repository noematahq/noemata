import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import type { SessionSummary } from '@noemata/specs/api/agent/agent_specs.ts';
import type { AgentModels } from '@noemata/specs/model/agent/model_option.ts';
import type { AgentLoginRequired } from '@noemata/specs/api/agent/agent_events.ts';
import type { AgentSessionHistory } from './agent_driver.ts';

/** What the server writes to the stdin of an agent read process, as JSON. */
export interface AgentReadRequest {
  provider: AgentProviderId;
  project_dir: string;
  /** The directory the agent runs in. */
  cwd: string;
  /** Path of the agent's executable; null resolves it from `PATH`. */
  executable_path: string | null;
  read:
    | { list_models: Record<string, never> }
    | { check_login: Record<string, never> }
    | { list_sessions: Record<string, never> }
    | { get_session_history: { session_id: string } }
    | { rename_session: { session_id: string; title: string } }
    | { delete_session: { session_id: string } };
}

/** What a read returns, by the key of {@link AgentReadRequest.read}. */
export interface AgentReadResults {
  list_models: AgentModels;
  check_login: AgentLoginRequired | null;
  list_sessions: SessionSummary[];
  get_session_history: AgentSessionHistory;
  rename_session: boolean;
  delete_session: null;
}

/** What an agent read process writes to stdout, as JSON. */
export type AgentReadResponse = { ok: { value: unknown } } | { error: { message: string } };
