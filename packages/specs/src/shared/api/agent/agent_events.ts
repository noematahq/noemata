import type { AgentImageRef } from './agent_image.ts';

/** Events emitted by an agent turn. Tool inputs retain their provider values. */

/** Session ID returned by the agent. */
interface AgentSystemEvent {
  system: { session_id: string };
}

/** Text emitted by the assistant. */
interface AgentTextEvent {
  text: { text: string };
}

/** Thinking text emitted by the assistant. */
interface AgentThinkingEvent {
  thinking: { text: string };
}

/** The agent invoked a tool; `input` is the raw provider tool input. */
interface AgentToolUseEvent {
  tool_use: { id: string; name: string; input: unknown };
}

/** Tool result paired with a tool call by `tool_use_id`. */
interface AgentToolResultEvent {
  tool_result: { tool_use_id: string; is_error: boolean; text: string };
}

/**
 * A `noemata` command run by a tool call. The server sends a running command
 * again with the same `id` after it ends.
 */
export interface AgentCommandEvent {
  command: {
    id: string;
    /** The tool call that ran the command. */
    tool_use_id: string;
    /** The command's arguments after the executable. */
    argv: string[];
    /** Exit code, or `null` while the command runs and when a signal ended it. */
    exit_code: number | null;
    /** Run time in milliseconds, or `null` when `exit_code` is `null`. */
    duration_ms: number | null;
    /** The image that the command wrote. Absent when the command recorded none. */
    image?: AgentImageRef;
  };
}

/** A draft file that differs between the start and the end of a turn. */
export interface AgentFileChange {
  /** Path relative to the project directory. */
  path: string;
  kind: 'added' | 'modified' | 'deleted';
}

/**
 * Draft files that changed between the start and end of a turn, including
 * changes made by other processes. Sent after the turn ends when files changed.
 */
export interface AgentFileChangesEvent {
  file_changes: {
    /** Position of the turn in its session, starting at 1. */
    turn: number;
    /** The changed files, ordered by path. */
    files: AgentFileChange[];
  };
}

/** Tokens in the model context after the latest model call. */
export interface AgentUsageEvent {
  usage: { context_tokens: number };
}

/**
 * The context window of the model, in tokens. Claude Code reports it with the
 * turn's result; Codex reports it with each usage update.
 */
export interface AgentContextWindowEvent {
  context_window: { tokens: number };
}

/** Terminal event for the turn. */
interface AgentResultEvent {
  result: {
    session_id: string;
    is_error: boolean;
    /** Absent when the provider does not report monetary cost. */
    total_cost_usd?: number;
    num_turns: number;
  };
}

/** Error raised while running the turn. */
interface AgentErrorEvent {
  error: { message: string };
}

/** The agent's login is missing or expired and could not be refreshed. */
export interface AgentLoginRequired {
  /** The reason the agent reported. */
  message: string;
}

/** The turn failed because the agent needs a new login. */
interface AgentLoginRequiredEvent {
  login_required: AgentLoginRequired;
}

/** One prompt that a turn answers. */
export interface AgentUserPrompt {
  /** Message ID assigned by the panel or provider. */
  message_id: string;
  /** The prompt as the agent stores it, which can end with context sections. */
  text: string;
  /** Image references sent with the prompt. Absent when the prompt has no stored images. */
  images?: AgentImageRef[];
}

/**
 * Prompts answered by one turn, ordered oldest first. Prompts that wait in
 * the queue together can be answered by the same turn. Session history stores
 * one user event per turn, and a followed stream starts with that event.
 */
interface AgentUserEvent {
  user: { prompts: AgentUserPrompt[] };
}

export type AgentEvent =
  | AgentSystemEvent
  | AgentUserEvent
  | AgentTextEvent
  | AgentThinkingEvent
  | AgentToolUseEvent
  | AgentToolResultEvent
  | AgentCommandEvent
  | AgentFileChangesEvent
  | AgentUsageEvent
  | AgentContextWindowEvent
  | AgentResultEvent
  | AgentErrorEvent
  | AgentLoginRequiredEvent;
