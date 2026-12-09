import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentModels } from '@noemata/specs/model/agent/model_option.ts';
import type { SessionSummary } from '@noemata/specs/api/agent/agent_specs.ts';
import type { AgentEvent, AgentLoginRequired } from '@noemata/specs/api/agent/agent_events.ts';
import type { AgentDriver, AgentSessionHistory } from '../agent_driver.ts';
import type { EnabledAgent } from '../resolve_enabled_agent.ts';
import {
  agentSessionDir,
  agentTurnFiles,
  latestAgentTurn,
  listAgentSessionIds,
  readOptionalFile,
  exists,
} from '../agent_session_files.ts';
import { readSessionProvider } from '../agent_session_provider.ts';
import { readTurnMessage, turnUserPrompts } from '../agent_messages.ts';
import { workerLineToEvents } from '../agent_worker_events.ts';
import { piLoginRequired } from './pi_login.ts';
import { piModelOption, piModels } from './pi_models.ts';
import { piSessionFile } from './pi_session.ts';

/** Reads Noemata-owned Pi conversations; native history stays inside each session directory. */
export class PiDriver implements AgentDriver {
  readonly #agent: EnabledAgent;
  constructor(agent: EnabledAgent) {
    this.#agent = agent;
  }

  async listModels(signal: AbortSignal): Promise<AgentModels> {
    const { models, defaultModel } = await piModels(this.#agent.cwd, signal);
    return {
      models: models.map(piModelOption),
      ...(defaultModel && {
        default_model: {
          label: piModelOption(defaultModel).label,
          effort_levels: piModelOption(defaultModel).effort_levels,
        },
      }),
    };
  }
  /** Checks the provider of the default model; other providers are checked when a turn starts. */
  async checkLogin(signal: AbortSignal): Promise<AgentLoginRequired | null> {
    const { runtime, defaultModel } = await piModels(this.#agent.cwd, signal);
    return piLoginRequired(runtime, defaultModel, signal);
  }

  async listSessions(signal: AbortSignal): Promise<SessionSummary[]> {
    const ids = await listAgentSessionIds(this.#agent.projectDir);
    const sessions = await Promise.all(
      ids.map(async (id): Promise<SessionSummary | null> => {
        signal.throwIfAborted();
        const dir = agentSessionDir(this.#agent.projectDir, id);
        if ((await readSessionProvider(dir)) !== 'pi') {
          return null;
        }
        const latest = await latestAgentTurn(dir);
        if (!latest) {
          return null;
        }
        const [title, first, modified] = await Promise.all([
          readOptionalFile(join(dir, 'pi-title')),
          readTurnMessage(agentTurnFiles(dir, 1)),
          stat(latest.message),
        ]);
        return {
          provider: 'pi',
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
        const [message, output] = await Promise.all([
          readTurnMessage(turn),
          readOptionalFile(turn.events),
        ]);
        return [
          ...(message ? [{ user: { prompts: turnUserPrompts(message) } }] : []),
          ...(output?.split('\n').flatMap(workerLineToEvents) ?? []),
        ];
      }),
    );
    const events = turns.flat();
    const first = events.find((event) => 'user' in event);
    const title = await readOptionalFile(join(dir, 'pi-title'));
    return {
      title:
        title ??
        (first && 'user' in first ? first.user.prompts[0]?.text.split('\n')[0] : 'Untitled'),
      events,
    };
  }

  async renameSession(sessionId: string, title: string, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted();
    const dir = agentSessionDir(this.#agent.projectDir, sessionId);
    if (!(await exists(piSessionFile(dir)))) {
      return false;
    }
    await writeFile(join(dir, 'pi-title'), title, { signal });
    return true;
  }

  async deleteSession(_sessionId: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    // AgentSessions removes the native transcript together with the conversation directory.
  }
}
