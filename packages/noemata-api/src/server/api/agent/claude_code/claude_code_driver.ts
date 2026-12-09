import {
  deleteSession,
  getSessionInfo,
  getSessionMessages,
  listSessions,
  query,
  renameSession,
  type SDKSessionInfo,
  type SDKUserMessage,
  type SessionMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type {
  AgentEvent,
  AgentLoginRequired,
  AgentUserPrompt,
} from '@noemata/specs/api/agent/agent_events.ts';
import type { AgentModels } from '@noemata/specs/model/agent/model_option.ts';
import { onAbort } from '@noemata/std/abort.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import type { SessionSummary } from '@noemata/specs/api/agent/agent_specs.ts';
import type { AgentSessionHistory } from '../agent_driver.ts';
import type { EnabledAgentFor } from '../resolve_enabled_agent.ts';
import { toAgentModels } from './claude_code_models.ts';
import { contextTokens, toolResultText } from './claude_code_turn.ts';
import { resolveClaudeExecutable } from './resolve_claude_executable.ts';

/** Reads models, sessions, and history from Claude Code. */
export class ClaudeCodeDriver {
  private readonly agentCwd: string;
  private readonly executablePath: string | undefined;

  constructor({ config, cwd }: EnabledAgentFor<'claude_code'>) {
    this.agentCwd = cwd;
    this.executablePath = config.executable_path;
  }

  /** Returns the models and the default model reported by the installed Claude Code CLI. */
  async listModels(signal: AbortSignal): Promise<AgentModels> {
    const pathToClaudeCodeExecutable = await resolveClaudeExecutable(this.executablePath);
    const closed = Promise.withResolvers<void>();
    // Keep the query open until `supportedModels()` completes.
    const noPrompt: AsyncIterable<SDKUserMessage> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          await closed.promise;
          return { done: true, value: undefined };
        },
      }),
    };
    const startedQuery = query({
      prompt: noPrompt,
      options: {
        cwd: this.agentCwd,
        pathToClaudeCodeExecutable,
        abortController: toAbortController(signal),
        settingSources: ['user', 'project'],
      },
    });
    try {
      return toAgentModels(await startedQuery.supportedModels());
    } finally {
      startedQuery.close();
      closed.resolve();
    }
  }

  /**
   * Returns `null`; Claude Code detects expired logins during model requests.
   */
  async checkLogin(): Promise<AgentLoginRequired | null> {
    return null;
  }

  async listSessions(): Promise<SessionSummary[]> {
    // List sessions from this working directory, excluding other worktrees.
    const sessions = await listSessions({ dir: this.agentCwd, includeWorktrees: false });
    return sessions.map((session) => ({
      provider: 'claude_code',
      id: session.sessionId,
      title: sessionTitle(session),
      last_modified: session.lastModified,
    }));
  }

  async getSessionHistory(sessionId: string): Promise<AgentSessionHistory> {
    const [info, messages] = await Promise.all([
      getSessionInfo(sessionId, { dir: this.agentCwd }),
      getSessionMessages(sessionId, { dir: this.agentCwd }),
    ]);
    const events = messages.flatMap(historicalToEvents);
    // The panel shows the latest context size; earlier usage events carry nothing else.
    const lastUsage = events.findLastIndex((event) => 'usage' in event);
    return {
      title: info ? sessionTitle(info) : 'Untitled',
      events: events.filter((event, index) => !('usage' in event) || index === lastUsage),
    };
  }

  /** Sets the session's custom title. Returns `false` when Claude Code stores no transcript. */
  async renameSession(sessionId: string, title: string): Promise<boolean> {
    if (!(await getSessionInfo(sessionId, { dir: this.agentCwd }))) {
      return false;
    }
    await renameSession(sessionId, title, { dir: this.agentCwd });
    return true;
  }

  /** Deletes the session's transcript. Does nothing when Claude Code stores none. */
  async deleteSession(sessionId: string): Promise<void> {
    // `deleteSession` throws for a session without a transcript.
    if (await getSessionInfo(sessionId, { dir: this.agentCwd })) {
      await deleteSession(sessionId, { dir: this.agentCwd });
    }
  }
}

/** Returns the session's custom title, summary, first prompt, or `Untitled`. */
function sessionTitle(info: SDKSessionInfo): string {
  return info.customTitle || info.summary || info.firstPrompt || 'Untitled';
}

/** Converts a stored message to agent events. */
function historicalToEvents(message: SessionMessage): AgentEvent[] {
  const body = isPlainObject(message.message) ? message.message : undefined;
  const content = body?.content;
  if (message.type === 'assistant') {
    const tokens = contextTokens(body?.usage);
    return [
      // Subagent calls have their own context; the usage of the main loop is the session's.
      ...(message.parent_tool_use_id === null && tokens > 0
        ? [{ usage: { context_tokens: tokens } }]
        : []),
      ...assistantContentToEvents(content),
    ];
  }
  if (message.type === 'user') {
    return userContentToEvents(message.uuid, content);
  }
  return [];
}

function assistantContentToEvents(content: unknown): AgentEvent[] {
  if (typeof content === 'string') {
    return content ? [{ text: { text: content } }] : [];
  }
  if (!Array.isArray(content)) {
    return [];
  }
  const events: AgentEvent[] = [];
  for (const block of content) {
    if (!isPlainObject(block)) {
      continue;
    }
    if (block.type === 'text' && typeof block.text === 'string' && block.text) {
      events.push({ text: { text: block.text } });
    } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
      events.push({ thinking: { text: block.thinking } });
    } else if (block.type === 'tool_use') {
      events.push({
        tool_use: {
          id: String(block.id ?? ''),
          name: String(block.name ?? ''),
          input: block.input,
        },
      });
    }
  }
  return events;
}

/**
 * Converts a stored user message to one event containing its text blocks as
 * prompts. Session turn files restore the individual IDs of later prompts.
 */
function userContentToEvents(id: string, content: unknown): AgentEvent[] {
  if (typeof content === 'string') {
    return content ? [{ user: { prompts: [{ message_id: id, text: content }] } }] : [];
  }
  if (!Array.isArray(content)) {
    return [];
  }
  const events: AgentEvent[] = [];
  const prompts: AgentUserPrompt[] = [];
  for (const block of content) {
    if (!isPlainObject(block)) {
      continue;
    }
    if (block.type === 'text' && typeof block.text === 'string' && block.text) {
      prompts.push({ message_id: id, text: block.text });
    } else if (block.type === 'tool_result') {
      events.push({
        tool_result: {
          tool_use_id: String(block.tool_use_id ?? ''),
          is_error: Boolean(block.is_error),
          text: toolResultText(block.content),
        },
      });
    }
  }
  return prompts.length === 0 ? events : [{ user: { prompts } }, ...events];
}

/** Bridge the standard `AbortSignal` to the `AbortController` the SDK expects. */
function toAbortController(signal: AbortSignal): AbortController {
  const controller = new AbortController();
  onAbort(signal, () => controller.abort());
  return controller;
}
