import type { AgentEffortLevel } from './agent_models.ts';

/** Slash commands shown in the composer and resolved before a prompt is sent. */

/** A slash command offered in the composer's command menu. */
export interface AgentCommand {
  /** Token typed after the slash, e.g. `clear` for `/clear`. */
  name: string;
  /** One-line description shown in the command menu. */
  description: string;
}

/**
 * The commands the panel offers.
 *
 * - `/clear [title]` starts a new conversation without sending a prompt.
 *   Text after the command names the conversation the panel leaves.
 */
export const AGENT_COMMANDS: readonly AgentCommand[] = [
  { name: 'clear', description: 'Start a new conversation' },
];

/** Matches a draft containing only a slash command prefix. */
const COMMAND_TOKEN = /^\/(\w*)$/;

/** Matches a leading command and its optional text argument. */
const COMMAND_LINE = /^\/(\w+)(?:[ \t]+([\s\S]*))?$/;

/** Returns commands matching the draft's slash prefix, or `undefined` when none match. */
export function commandMenu(draft: string): AgentCommand[] | undefined {
  const match = COMMAND_TOKEN.exec(draft);
  if (!match) {
    return undefined;
  }
  const token = match[1].toLowerCase();
  const matches = AGENT_COMMANDS.filter((command) => command.name.startsWith(token));
  return matches.length > 0 ? matches : undefined;
}

/** The parameters of one turn. */
export interface ResolvedTurn {
  /** Message sent to the agent, with the command token stripped. */
  text: string;
  /** Model id; `''` selects the agent's default. */
  model: string;
  /** Reasoning effort; omit to keep the agent's default. */
  effort?: AgentEffortLevel;
}

/** The action resolved from a composer draft. */
export type ResolvedDraft =
  | { turn: ResolvedTurn }
  | {
      clear: {
        /** Title to assign to the conversation the panel leaves, when provided. */
        title?: string;
      };
    };

/** Resolves /clear or sends a nonempty draft with the selected model and effort. */
export function resolveDraft(
  draft: string,
  context: {
    selectedModel: string;
    /** Absent when the selected model takes no effort level. */
    selectedEffort: AgentEffortLevel | undefined;
  },
): ResolvedDraft | undefined {
  const match = COMMAND_LINE.exec(draft);
  const rest = (match?.[2] ?? '').trim();
  if (match?.[1] === 'clear') {
    return { clear: rest ? { title: rest } : {} };
  }
  const text = draft.trim();
  if (!text) {
    return undefined;
  }
  return {
    turn: {
      text,
      model: context.selectedModel,
      ...(context.selectedEffort ? { effort: context.selectedEffort } : {}),
    },
  };
}
