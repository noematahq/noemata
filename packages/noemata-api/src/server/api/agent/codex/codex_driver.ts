import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { whichBinary } from '@noemata/std/server/which.ts';
import type { AgentModels } from '@noemata/specs/model/agent/model_option.ts';
import type { SessionSummary } from '@noemata/specs/api/agent/agent_specs.ts';
import type { AgentEvent, AgentLoginRequired } from '@noemata/specs/api/agent/agent_events.ts';
import type { AgentDriver, AgentSessionHistory } from '../agent_driver.ts';
import type { EnabledAgentFor } from '../resolve_enabled_agent.ts';
import {
  agentSessionDir,
  agentTurnFiles,
  latestAgentTurn,
  listAgentSessionIds,
  readOptionalFile,
  readTurnEvents,
} from '../agent_session_files.ts';
import { readSessionProvider } from '../agent_session_provider.ts';
import { readTurnMessage, turnUserPrompts } from '../agent_messages.ts';
import { agentTurnEnvironment } from '../agent_turn_environment.ts';
import { workerLineToEvents } from '../agent_worker_events.ts';
import { CODEX_EFFORT_LEVELS } from './codex_effort.ts';
import { listCodexModels, type CodexModel } from './codex_models.ts';
import { CodexError } from './codex_errors.ts';
import { codexLoginRequired } from './codex_login.ts';
import { CodexRPC } from './codex_rpc.ts';
import { readCodexThread } from './codex_session.ts';

/** Reads Noemata-owned Codex conversations and manages their native threads. */
export class CodexDriver implements AgentDriver {
  readonly #agent: EnabledAgentFor<'codex'>;
  constructor(agent: EnabledAgentFor<'codex'>) {
    this.#agent = agent;
  }

  async #withRPC<T>(signal: AbortSignal, run: (rpc: CodexRPC) => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const executable = this.#agent.config.executable_path ?? (await whichBinary('codex'));
    if (!executable) {
      throw new CodexError(
        'Install Codex and run codex login, or set agents.codex.executable_path',
      );
    }
    const rpc = new CodexRPC(
      executable,
      this.#agent.cwd,
      agentTurnEnvironment(process.env, null),
      signal,
    );
    try {
      await rpc.initialize(signal);
      return await run(rpc);
    } finally {
      await rpc.close();
    }
  }

  listModels(signal: AbortSignal): Promise<AgentModels> {
    return this.#withRPC(signal, async (rpc) => {
      const catalog = await listCodexModels(rpc, signal);
      const option = (model: CodexModel) => ({
        name: model.model,
        label: model.displayName,
        effort_levels: CODEX_EFFORT_LEVELS.filter((effort) =>
          model.supportedReasoningEfforts.some((entry) => entry.reasoningEffort === effort),
        ),
      });
      const defaultModel = catalog.find((model) => model.isDefault);
      return {
        models: catalog.filter((model) => !model.hidden).map(option),
        ...(defaultModel && {
          default_model: {
            label: defaultModel.displayName,
            effort_levels: option(defaultModel).effort_levels,
          },
        }),
      };
    });
  }

  checkLogin(signal: AbortSignal): Promise<AgentLoginRequired | null> {
    return this.#withRPC(signal, (rpc) => codexLoginRequired(rpc, signal));
  }

  async listSessions(signal: AbortSignal): Promise<SessionSummary[]> {
    const ids = await listAgentSessionIds(this.#agent.projectDir);
    const sessions = await Promise.all(
      ids.map(async (id): Promise<SessionSummary | null> => {
        signal.throwIfAborted();
        const dir = agentSessionDir(this.#agent.projectDir, id);
        if ((await readSessionProvider(dir)) !== 'codex') {
          return null;
        }
        const latest = await latestAgentTurn(dir);
        if (!latest) {
          return null;
        }
        const [title, first, modified] = await Promise.all([
          readOptionalFile(join(dir, 'codex-title')),
          readTurnMessage(agentTurnFiles(dir, 1)),
          stat(latest.message),
        ]);
        return {
          provider: 'codex',
          id,
          title: title ?? first?.prompts[0].text.split('\n')[0] ?? 'Untitled',
          last_modified: modified.mtimeMs,
        };
      }),
    );
    return sessions
      .filter((session) => session !== null)
      .sort((a, b) => b.last_modified - a.last_modified);
  }

  async getSessionHistory(sessionId: string, signal: AbortSignal): Promise<AgentSessionHistory> {
    const dir = agentSessionDir(this.#agent.projectDir, sessionId);
    const latest = await latestAgentTurn(dir);
    const turns = await Promise.all(
      Array.from({ length: latest?.index ?? 0 }, async (_, index): Promise<AgentEvent[]> => {
        signal.throwIfAborted();
        const turn = agentTurnFiles(dir, index + 1);
        const [message, events] = await Promise.all([
          readTurnMessage(turn),
          readTurnEvents(turn, workerLineToEvents),
        ]);
        return [...(message ? [{ user: { prompts: turnUserPrompts(message) } }] : []), ...events];
      }),
    );
    const events = turns.flat();
    const first = events.find((event) => 'user' in event);
    const title = await readOptionalFile(join(dir, 'codex-title'));
    return {
      title:
        title ??
        (first && 'user' in first ? first.user.prompts[0]?.text.split('\n')[0] : undefined) ??
        'Untitled',
      events,
    };
  }

  async renameSession(sessionId: string, title: string, signal: AbortSignal): Promise<boolean> {
    const dir = agentSessionDir(this.#agent.projectDir, sessionId);
    const threadId = await readCodexThread(dir);
    if (threadId === null) {
      return false;
    }
    await this.#withRPC(signal, (rpc) =>
      rpc.request('thread/name/set', { threadId, name: title }, signal),
    );
    await writeFile(join(dir, 'codex-title'), title);
    return true;
  }

  async deleteSession(sessionId: string, signal: AbortSignal): Promise<void> {
    const threadId = await readCodexThread(agentSessionDir(this.#agent.projectDir, sessionId));
    if (threadId !== null) {
      await this.#withRPC(signal, (rpc) => rpc.request('thread/delete', { threadId }, signal));
    }
  }
}
