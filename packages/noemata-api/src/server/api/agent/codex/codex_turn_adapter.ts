import { fileURLToPath } from 'node:url';
import { whichBinary } from '@noemata/std/server/which.ts';
import { agentTurnEnvironment } from '../agent_turn_environment.ts';
import type { AgentTurnAdapter } from '../agent_turn_adapter.ts';
import { workerLineToEvents } from '../agent_worker_events.ts';
import { CODEX_EFFORT_LEVELS } from './codex_effort.ts';
import { CodexError } from './codex_errors.ts';
import { readCodexThread } from './codex_session.ts';

export const codexTurnAdapter: AgentTurnAdapter<'codex'> = {
  effortLevels: CODEX_EFFORT_LEVELS,
  capabilities: () => [],
  async command(agent, turn) {
    const executable = agent.config.executable_path ?? (await whichBinary('codex'));
    if (!executable) {
      throw new CodexError(
        'Install Codex and run codex login, or set agents.codex.executable_path',
      );
    }
    const { config } = agent;
    return {
      executable: process.execPath,
      args: [
        fileURLToPath(turn.workerFilename),
        'codex-turn',
        turn.sessionDir,
        executable,
        JSON.stringify({
          model: turn.model,
          effort: turn.effort,
          thinking: turn.thinking,
          approval_policy: config.approval_policy,
          approvals_reviewer: config.approvals_reviewer,
          permission_profile:
            'permission_profile' in config ? config.permission_profile : undefined,
          sandbox_mode: 'sandbox_mode' in config ? config.sandbox_mode : undefined,
          sandbox_workspace_write:
            'sandbox_workspace_write' in config ? config.sandbox_workspace_write : undefined,
        }),
      ],
      env: {
        ...agentTurnEnvironment(process.env, turn.sessionId),
        NOEMATA_PROJECT_DIR: agent.projectDir,
      },
      cwd: agent.cwd,
    };
  },
  input(sessionId, messageId, prompts) {
    return JSON.stringify({ session_id: sessionId, message_id: messageId, prompts });
  },
  parseLine: workerLineToEvents,
  async hasStoredSession(sessionDir) {
    return (await readCodexThread(sessionDir)) !== null;
  },
};
