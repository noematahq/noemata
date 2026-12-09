import type {
  ModelUsage,
  SDKAssistantMessageError,
  SDKMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import { numberField } from '../number_field.ts';
import { readOverviewSkill } from '../read_overview_skill.ts';
import type { AgentTurn, AgentTurnPrompt } from '../agent_turn_adapter.ts';
import { agentTurnEnvironment } from '../agent_turn_environment.ts';
import type { AgentTurnCommand } from '../agent_turn_process.ts';
import { PANEL_INSTRUCTIONS } from '../panel_instructions.ts';
import type { EnabledAgentFor } from '../resolve_enabled_agent.ts';
import { resolveClaudeExecutable } from './resolve_claude_executable.ts';

/** Assistant message errors that a new `claude auth login` resolves. */
const LOGIN_ERRORS: ReadonlySet<SDKAssistantMessageError> = new Set([
  'authentication_failed',
  'oauth_org_not_allowed',
]);

/** Interactive tools that require direct user input. */
const INTERACTIVE_TOOLS = ['AskUserQuestion', 'ExitPlanMode'];

/** Builds the Claude Code CLI command for one turn. */
export async function claudeCodeTurnCommand(
  { config, cwd }: EnabledAgentFor<'claude_code'>,
  turn: AgentTurn,
): Promise<AgentTurnCommand> {
  const [overviewSkill, executable] = await Promise.all([
    readOverviewSkill(cwd),
    resolveClaudeExecutable(config.executable_path),
  ]);
  const args = [
    '--print',
    // The input is one user message that carries the panel's message ID.
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    ...(turn.resume ? ['--resume', turn.sessionId] : ['--session-id', turn.sessionId]),
    ...(turn.model ? ['--model', turn.model] : []),
    ...(turn.thinking === false ? ['--thinking', 'disabled'] : []),
    ...(turn.effort ? ['--effort', turn.effort] : []),
    '--permission-mode',
    config.permission_mode ?? 'auto',
    // Load workspace instructions and the user's Claude Code settings.
    '--setting-sources=user,project',
    '--append-system-prompt',
    [PANEL_INSTRUCTIONS, overviewSkill].filter((part) => part !== null).join('\n\n'),
    '--disallowedTools',
    INTERACTIVE_TOOLS.join(','),
  ];
  const env = {
    ...agentTurnEnvironment(process.env, turn.sessionId),
    CLAUDE_CODE_ENTRYPOINT: 'sdk-ts',
  };
  return { executable, args, env, cwd };
}

/**
 * Builds one user message for the turn's stdin. Claude Code stores it under
 * `messageId`. Each prompt's images precede its text as image content. A
 * single prompt without images is sent as a string.
 */
export function claudeCodeTurnInput(
  sessionId: string,
  messageId: string,
  prompts: readonly AgentTurnPrompt[],
): string {
  const [only] = prompts;
  const message = {
    type: 'user',
    uuid: messageId,
    session_id: sessionId,
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content:
        prompts.length === 1 && only !== undefined && only.images.length === 0
          ? only.text
          : prompts.flatMap(({ text, images }) => [
              ...images.map((image) => ({
                type: 'image',
                source: { type: 'base64', media_type: image.media_type, data: image.data },
              })),
              { type: 'text', text },
            ]),
    },
  };
  return `${JSON.stringify(message)}\n`;
}

function isSDKMessage(value: unknown): value is SDKMessage {
  return (
    typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string'
  );
}

/**
 * Maps one line of a turn's output to wire events. A line that is not a JSON
 * message, such as a line the process wrote to stderr, maps to no event.
 */
export function claudeCodeLineToEvents(line: string): AgentEvent[] {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return [];
  }
  return isSDKMessage(message) ? toAgentEvents(message) : [];
}

/** Converts an SDK message to zero or more agent events. */
function toAgentEvents(message: SDKMessage): AgentEvent[] {
  switch (message.type) {
    case 'system':
      return message.subtype === 'init' ? [{ system: { session_id: message.session_id } }] : [];
    case 'assistant': {
      if (message.error !== undefined && LOGIN_ERRORS.has(message.error)) {
        const text = toolResultText(message.message.content);
        return [{ login_required: { message: text || 'Claude Code could not authenticate.' } }];
      }
      const events: AgentEvent[] = [];
      // Subagent calls have their own context; the usage of the main loop is the session's.
      const tokens = contextTokens(message.message.usage);
      if (message.parent_tool_use_id === null && tokens > 0) {
        events.push({ usage: { context_tokens: tokens } });
      }
      for (const block of message.message.content) {
        if (typeof block === 'string') {
          continue;
        }
        if (block.type === 'text' && block.text) {
          events.push({ text: { text: block.text } });
        } else if (block.type === 'thinking' && block.thinking) {
          events.push({ thinking: { text: block.thinking } });
        } else if (block.type === 'tool_use') {
          events.push({ tool_use: { id: block.id, name: block.name, input: block.input } });
        }
      }
      return events;
    }
    case 'user': {
      // Claude Code returns tool results in a user message.
      const content = message.message.content;
      if (typeof content === 'string') {
        return [];
      }
      const events: AgentEvent[] = [];
      for (const block of content) {
        if (typeof block !== 'string' && block.type === 'tool_result') {
          events.push({
            tool_result: {
              tool_use_id: block.tool_use_id,
              is_error: block.is_error ?? false,
              text: toolResultText(block.content),
            },
          });
        }
      }
      return events;
    }
    case 'result': {
      const window = contextWindow(message.modelUsage);
      return [
        ...(window === undefined ? [] : [{ context_window: { tokens: window } }]),
        {
          result: {
            session_id: message.session_id,
            is_error: message.is_error,
            total_cost_usd: message.total_cost_usd,
            num_turns: message.num_turns,
          },
        },
      ];
    }
    default:
      return [];
  }
}

/**
 * Returns the tokens in the model context after the call that `usage`
 * reports: the prompt tokens read from the cache, written to it, and sent
 * uncached. Accepts the usage object of a stored or streamed assistant
 * message. The first assistant message of a turn reports zero tokens; callers
 * skip it.
 */
export function contextTokens(usage: unknown): number {
  return (
    numberField(usage, 'input_tokens') +
    numberField(usage, 'cache_creation_input_tokens') +
    numberField(usage, 'cache_read_input_tokens')
  );
}

/**
 * Returns the context window of the model that used the most prompt tokens
 * in the turn, or `undefined` when the result reports no model usage.
 */
function contextWindow(modelUsage: Record<string, ModelUsage> | undefined): number | undefined {
  let main: ModelUsage | undefined;
  for (const usage of Object.values(modelUsage ?? {})) {
    if (main === undefined || promptTokens(usage) > promptTokens(main)) {
      main = usage;
    }
  }
  return main?.contextWindow;
}

function promptTokens(usage: ModelUsage): number {
  return usage.inputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens;
}

/** Joins the text parts of message or tool result content. */
export function toolResultText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part && typeof part === 'object' && 'type' in part && part.type === 'text' && 'text' in part
          ? String(part.text)
          : '',
      )
      .filter(Boolean)
      .join('\n');
  }
  return '';
}
