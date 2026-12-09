import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import type { AgentLoginRequired } from '@noemata/specs/api/agent/agent_events.ts';
import type { SessionSummary } from '@noemata/specs/api/agent/agent_specs.ts';
import type { AgentModels } from '@noemata/specs/model/agent/model_option.ts';
import { abortError, onAbort } from '@noemata/std/abort.ts';
import type { AgentDriver, AgentSessionHistory } from './agent_driver.ts';
import { AgentReadError } from './agent_read_errors.ts';
import type {
  AgentReadRequest,
  AgentReadResponse,
  AgentReadResults,
} from './agent_read_protocol.ts';
import { agentTurnEnvironment } from './agent_turn_environment.ts';
import type { EnabledAgent } from './resolve_enabled_agent.ts';

function parseResponse(output: string): AgentReadResponse {
  const response: unknown = JSON.parse(output);
  if (typeof response === 'object' && response !== null) {
    if ('ok' in response && typeof response.ok === 'object' && response.ok !== null) {
      return { ok: { value: 'value' in response.ok ? response.ok.value : undefined } };
    }
    if (
      'error' in response &&
      typeof response.error === 'object' &&
      response.error !== null &&
      'message' in response.error &&
      typeof response.error.message === 'string'
    ) {
      return { error: { message: response.error.message } };
    }
  }
  throw new Error('The agent read process wrote an unknown response');
}

/** Runs each agent read or stored-session update in a short-lived Node process. */
export class AgentReadProcess implements AgentDriver {
  readonly #filename: string;
  readonly #agent: EnabledAgent;

  /** @param filename Entry script for the child process. */
  constructor(filename: URL, agent: EnabledAgent) {
    this.#filename = fileURLToPath(filename);
    this.#agent = agent;
  }

  /**
   * Runs one read in a child process. Aborts the child when `signal` aborts.
   *
   * @throws {AgentReadError} when the read fails or the process writes no response.
   */
  async #read<Name extends keyof AgentReadResults>(
    name: Name,
    read: AgentReadRequest['read'],
    signal: AbortSignal,
  ): Promise<AgentReadResults[Name]> {
    if (signal.aborted) {
      throw abortError();
    }
    const request: AgentReadRequest = {
      provider: this.#agent.provider,
      project_dir: this.#agent.projectDir,
      cwd: this.#agent.cwd,
      executable_path:
        'executable_path' in this.#agent.config
          ? (this.#agent.config.executable_path ?? null)
          : null,
      read,
    };
    const child = spawn(process.execPath, [this.#filename], {
      stdio: ['pipe', 'pipe', 'pipe'],
      // The provider SDKs start the provider's executable from this process.
      env: agentTurnEnvironment(process.env, null),
    });
    const stopListening = onAbort(signal, () => child.kill('SIGTERM'));
    try {
      child.stdin.end(JSON.stringify(request));
      const [output, errorOutput] = await Promise.all([
        text(child.stdout),
        text(child.stderr),
        once(child, 'close'),
      ]);
      if (signal.aborted) {
        throw abortError();
      }
      let response: AgentReadResponse;
      try {
        response = parseResponse(output);
      } catch (cause) {
        throw new AgentReadError(
          `The agent read \`${name}\` returned no result: ${errorOutput.trim() || 'the process wrote no output'}`,
          { cause },
        );
      }
      if ('error' in response) {
        throw new AgentReadError(response.error.message);
      }
      // The read process answers `name` with a value of this type.
      return response.ok.value as AgentReadResults[Name];
    } finally {
      stopListening();
    }
  }

  listModels(signal: AbortSignal): Promise<AgentModels> {
    return this.#read('list_models', { list_models: {} }, signal);
  }

  checkLogin(signal: AbortSignal): Promise<AgentLoginRequired | null> {
    return this.#read('check_login', { check_login: {} }, signal);
  }

  listSessions(signal: AbortSignal): Promise<SessionSummary[]> {
    return this.#read('list_sessions', { list_sessions: {} }, signal);
  }

  getSessionHistory(sessionId: string, signal: AbortSignal): Promise<AgentSessionHistory> {
    return this.#read(
      'get_session_history',
      { get_session_history: { session_id: sessionId } },
      signal,
    );
  }

  renameSession(sessionId: string, title: string, signal: AbortSignal): Promise<boolean> {
    return this.#read(
      'rename_session',
      { rename_session: { session_id: sessionId, title } },
      signal,
    );
  }

  async deleteSession(sessionId: string, signal: AbortSignal): Promise<void> {
    await this.#read('delete_session', { delete_session: { session_id: sessionId } }, signal);
  }
}
