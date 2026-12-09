import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { AgentSessions } from './agent_sessions.ts';
import type { EnabledAgent } from './resolve_enabled_agent.ts';
import { stopAgentTurns } from './stop_agent_turns.ts';

const FAKE_AGENT = fileURLToPath(new URL('./testing/fake_agent.ts', import.meta.url));

describe('stopAgentTurns', () => {
  let projectDir: string;
  let sessions: AgentSessions;
  let agent: EnabledAgent;

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), 'agent-turns-'));
    agent = {
      provider: 'claude_code',
      projectDir,
      config: { executable_path: FAKE_AGENT, max_concurrent_turns: 1 },
      cwd: projectDir,
    };
    sessions = new AgentSessions({
      projectDir,
      logger: SILENT_LOGGER,
      agents: [agent],
      workerFilename: new URL('./agent_reads.ts', import.meta.url),
      draftPaths: async () => [],
      heldSessionIds: async () => new Set(),
    });
  });

  afterEach(async () => {
    await sessions.close();
    await rm(projectDir, { recursive: true, force: true });
  });

  it('stops running turns and removes queued prompts for the project', async () => {
    const running = '00000000-0000-4000-8000-000000000001';
    const queued = '00000000-0000-4000-8000-000000000002';
    const submit = (sessionId: string, text: string) =>
      sessions.submit(agent, { sessionId, messageId: randomUUID(), newSession: true, text });
    await submit(running, 'wait');
    await submit(queued, 'hello');
    expect(await sessions.statuses()).toEqual({ [running]: 'running', [queued]: 'queued' });

    expect(await stopAgentTurns(projectDir)).toBe(1);

    await expect.poll(() => sessions.statuses()).toEqual({});
    expect(await stopAgentTurns(projectDir)).toBe(0);
  });
});
