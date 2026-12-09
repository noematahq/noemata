import { readdir } from 'node:fs/promises';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import type { AgentUserPrompt } from '@noemata/specs/api/agent/agent_events.ts';
import type { AgentImage } from '@noemata/specs/api/agent/agent_image.ts';
import {
  AGENT_EFFORT_VALUES,
  type AgentEffortLevel,
} from '@noemata/specs/model/agent/model_option.ts';
import {
  agentImageRef,
  agentQueueDir,
  agentQueuedMessageFile,
  type AgentTurnFiles,
  isAgentUUID,
  readOptionalFile,
} from './agent_session_files.ts';

/** A prompt stored in a session queue or turn. */
export interface AgentMessage {
  /** The panel's UUID for the prompt. */
  message_id: string;
  /** Prompt text sent to the agent. */
  text: string;
  /** Model ID for the turn. Absent to use the agent default. */
  model?: string;
  /** Extended thinking for the turn. Absent to use the agent default. */
  thinking?: boolean;
  /** Reasoning effort for the turn. Absent to use the agent default. */
  effort?: AgentEffortLevel;
  /** Stored images for the prompt. Omit when it has none. */
  images?: AgentImage[];
  /** Queue position timestamp in milliseconds since the epoch. */
  queued_at: number;
}

/**
 * The prompts that one turn answers, oldest first. The prompts after the first
 * waited in the queue with it and run in the same turn.
 */
export interface AgentTurnMessage {
  prompts: [AgentMessage, ...AgentMessage[]];
}

/** Returns each turn prompt with its message ID, text, and stored image references. */
export function turnUserPrompts({ prompts }: AgentTurnMessage): AgentUserPrompt[] {
  return prompts.map(({ message_id, text, images }) => ({
    message_id,
    text,
    ...(images === undefined ? {} : { images: images.map(agentImageRef) }),
  }));
}

/** Returns the prompt whose model, thinking, and effort the turn uses. */
export function lastPrompt({ prompts }: AgentTurnMessage): AgentMessage {
  return prompts.at(-1) ?? prompts[0];
}

/**
 * Serializes the prompts of a turn for the turn's message file: the first
 * prompt's fields with the later prompts under `merged`.
 */
export function serializeTurnMessage([first, ...merged]: AgentTurnMessage['prompts']): string {
  return JSON.stringify({ ...first, merged });
}

function isEffortLevel(value: unknown): value is AgentEffortLevel {
  return AGENT_EFFORT_VALUES.some((level) => level === value);
}

function agentMessageOf(value: unknown): AgentMessage | null {
  if (
    !isPlainObject(value) ||
    typeof value.message_id !== 'string' ||
    typeof value.text !== 'string' ||
    typeof value.queued_at !== 'number'
  ) {
    return null;
  }
  return {
    message_id: value.message_id,
    text: value.text,
    model: typeof value.model === 'string' ? value.model : undefined,
    thinking: typeof value.thinking === 'boolean' ? value.thinking : undefined,
    effort: isEffortLevel(value.effort) ? value.effort : undefined,
    // The route validates image metadata before writing queued messages.
    images: Array.isArray(value.images) ? (value.images as AgentImage[]) : undefined,
    queued_at: value.queued_at,
  };
}

/** Returns the session's queued messages, oldest first. */
export async function listQueuedMessages(sessionDir: string): Promise<AgentMessage[]> {
  const names = await readdir(agentQueueDir(sessionDir)).catch(() => []);
  const messages = await Promise.all(
    names
      .map((name) => name.replace(/\.json$/, ''))
      .filter(isAgentUUID)
      .map((messageId) =>
        readOptionalFile(agentQueuedMessageFile(sessionDir, messageId)).then((text) =>
          text === null ? null : agentMessageOf(JSON.parse(text)),
        ),
      ),
  );
  return messages.filter((message) => message !== null).sort((a, b) => a.queued_at - b.queued_at);
}

/** Returns the message of a turn, or null when the turn has none. */
export async function readTurnMessage(turn: AgentTurnFiles): Promise<AgentTurnMessage | null> {
  const text = await readOptionalFile(turn.message);
  const value: unknown = text === null ? null : JSON.parse(text);
  const first = agentMessageOf(value);
  if (first === null || !isPlainObject(value)) {
    return null;
  }
  const merged = Array.isArray(value.merged)
    ? value.merged.map(agentMessageOf).filter((entry) => entry !== null)
    : [];
  return { prompts: [first, ...merged] };
}
