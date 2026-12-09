import type { AgentEvent, AgentLoginRequired } from '@noemata/specs/api/agent/agent_events.ts';
import type { SessionSummary } from '@noemata/specs/api/agent/agent_specs.ts';
import type { AgentModels } from '@noemata/specs/model/agent/model_option.ts';

/** A stored session's title and events. */
export interface AgentSessionHistory {
  title: string;
  events: AgentEvent[];
}

/** Provides model and session operations for one coding agent. */
export interface AgentDriver {
  /** Returns the models and the default model of the agent installation. */
  listModels(signal: AbortSignal): Promise<AgentModels>;
  /**
   * Checks the agent's login, refreshing stored credentials when supported.
   * Returns `null` when the login is valid or the agent has no login check.
   */
  checkLogin(signal: AbortSignal): Promise<AgentLoginRequired | null>;
  /** Returns stored sessions from the agent's working directory. */
  listSessions(signal: AbortSignal): Promise<SessionSummary[]>;
  /** Returns the title and events of a stored session. */
  getSessionHistory(sessionId: string, signal: AbortSignal): Promise<AgentSessionHistory>;
  /** Sets the title of the session the agent stores. Returns `false` when the agent stores none. */
  renameSession(sessionId: string, title: string, signal: AbortSignal): Promise<boolean>;
  /** Deletes the session the agent stores. Does nothing when the agent stores none. */
  deleteSession(sessionId: string, signal: AbortSignal): Promise<void>;
}
