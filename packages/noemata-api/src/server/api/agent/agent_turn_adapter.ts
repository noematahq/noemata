import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import type { AgentImageData } from '@noemata/specs/api/agent/agent_image.ts';
import type { AgentCapability } from '@noemata/specs/model/agent/agent_capability.ts';
import type { AgentProviderId } from '@noemata/specs/model/agent/agent_provider.ts';
import type { AgentEffortLevel } from '@noemata/specs/model/agent/model_option.ts';
import type { AgentTurnCommand } from './agent_turn_process.ts';
import type { EnabledAgentFor } from './resolve_enabled_agent.ts';

/** Decodes a complete output line; diagnostics and unrecognized messages produce no events. */
export type AgentLineParser = (line: string) => AgentEvent[];

/** One prompt of a turn's input. */
export interface AgentTurnPrompt {
  text: string;
  images: readonly AgentImageData[];
}

export interface AgentTurn {
  sessionId: string;
  sessionDir: string;
  workerFilename: URL;
  resume: boolean;
  model?: string;
  thinking?: boolean;
  effort?: AgentEffortLevel;
}

/**
 * Provider operations used by the durable turn queue and its output readers.
 * `P` narrows the agent each method receives to that provider's configuration.
 * The methods are declared as methods, so an adapter for one provider is
 * assignable to the catalog typed for every provider.
 */
export interface AgentTurnAdapter<P extends AgentProviderId = AgentProviderId> {
  /** Supported provider effort values, from lowest to highest. */
  effortLevels: readonly AgentEffortLevel[];
  /** The operations the configured provider offers in the panel beyond prompting. */
  capabilities(agent: EnabledAgentFor<P>): AgentCapability[];
  command(agent: EnabledAgentFor<P>, turn: AgentTurn): Promise<AgentTurnCommand>;
  /**
   * Builds the turn process's stdin. `messageId` is the first prompt's ID; the
   * provider stores the turn's input under it. `prompts` lists each prompt the
   * turn answers, oldest first.
   */
  input(sessionId: string, messageId: string, prompts: readonly AgentTurnPrompt[]): string;
  parseLine: AgentLineParser;
  hasStoredSession(sessionDir: string): Promise<boolean>;
}
