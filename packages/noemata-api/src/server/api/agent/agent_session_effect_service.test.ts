import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isAbortError } from '@noemata/std/abort.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { AgentSessionEffectError } from '@noemata/frames/shared/effects/agent_session_errors.ts';
import type { AgentSessionOperation } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { testTriggerContextValue as trigger } from '@noemata/frames/shared/effects/testing/trigger_context_value.ts';
import { readTurnMessage } from './agent_messages.ts';
import { createAgentSessionEffectService } from './agent_session_effect_service.ts';
import {
  agentQueueDir,
  agentSessionDir,
  agentTurnFiles,
  isAgentUUID,
  latestAgentTurn,
  listAgentSessionIds,
} from './agent_session_files.ts';
import { AgentSessions } from './agent_sessions.ts';
import type * as AgentTurnProcess from './agent_turn_process.ts';
import type { EnabledAgent } from './resolve_enabled_agent.ts';

const FAKE_AGENT = fileURLToPath(new URL('./testing/fake_agent.ts', import.meta.url));
/** Allow session file operations and fake agent processes up to 5 s to settle. */
const POLL = { timeout: 5_000 };

vi.mock('./claude_code/resolve_claude_executable.ts', () => ({
  resolveClaudeExecutable: async (path: string) => path,
}));

/** A test replaces `before` to pause a turn between its claim and its process start. */
const spawn = vi.hoisted(() => ({ before: Promise.resolve() }));
vi.mock('./agent_turn_process.ts', async (importOriginal) => {
  const original = await importOriginal<typeof AgentTurnProcess>();
  const spawnAgentTurn: typeof original.spawnAgentTurn = async (...args) => {
    await spawn.before;
    return original.spawnAgentTurn(...args);
  };
  return { ...original, spawnAgentTurn };
});

describe('agent session effect service', () => {
  let projectDir: string;
  let sessions: AgentSessions;
  let agent: EnabledAgent;
  let lifetime: AbortController;
  /** The draft listing and held sessions of the next read; a test replaces them to pause a call. */
  let draftPaths: () => Promise<string[]>;
  let heldSessionIds: () => Promise<Set<string>>;

  function openSessions(): AgentSessions {
    return new AgentSessions({
      projectDir,
      logger: SILENT_LOGGER,
      agents: [agent],
      workerFilename: new URL('./agent_reads.ts', import.meta.url),
      draftPaths: () => draftPaths(),
      heldSessionIds: () => heldSessionIds(),
    });
  }

  beforeEach(async () => {
    spawn.before = Promise.resolve();
    lifetime = new AbortController();
    projectDir = await mkdtemp(join(tmpdir(), 'agent-session-effect-'));
    agent = {
      provider: 'claude_code',
      projectDir,
      config: { executable_path: FAKE_AGENT },
      cwd: projectDir,
    };
    draftPaths = async () => [];
    heldSessionIds = async () => new Set();
    sessions = openSessions();
  });

  afterEach(async () => {
    lifetime.abort();
    await sessions.close();
    await rm(projectDir, { recursive: true, force: true });
  });

  const operation: AgentSessionOperation = {
    driver: 'claude_code',
    model: null,
    effort: null,
    sessions: [
      { prompt: 'Investigate checkout.', title: 'checkout' },
      { prompt: 'Investigate cart.', title: null },
    ],
  };

  /** The prompt text of the first turn of `sessionId`, once the turn has ended. */
  async function firstTurnPrompt(sessionId: string): Promise<string> {
    await expect.poll(async () => (await sessions.session(sessionId)).status, POLL).toBe('idle');
    const turn = agentTurnFiles(agentSessionDir(projectDir, sessionId), 1);
    const message = await readTurnMessage(turn);
    return (message?.prompts ?? []).map((prompt) => prompt.text).join('\n');
  }

  it('queues one new session per entry and keeps its title', async () => {
    const service = createAgentSessionEffectService({
      sessions,
      enabledAgent: (provider) => (provider === agent.provider ? agent : null),
    });
    const ids = await service(operation, trigger('run-1', 2, lifetime.signal), lifetime.signal);
    expect({
      uuids: ids.map(isAgentUUID),
      distinct: new Set(ids).size,
      prompts: await Promise.all(ids.map(firstTurnPrompt)),
      providers: await Promise.all(ids.map((id) => sessions.provider(id))),
      titles: await Promise.all(ids.map((id) => sessions.pendingTitle(id))),
    }).toEqual({
      uuids: [true, true],
      distinct: 2,
      prompts: ['Investigate checkout.', 'Investigate cart.'],
      providers: ['claude_code', 'claude_code'],
      titles: ['checkout', null],
    });
  });

  it('queues no second prompt when the same step runs again', async () => {
    const service = createAgentSessionEffectService({ sessions, enabledAgent: () => agent });
    const first = await service(operation, trigger('run-1', 2, lifetime.signal), lifetime.signal);
    await Promise.all(first.map(firstTurnPrompt));
    const again = await service(operation, trigger('run-1', 2, lifetime.signal), lifetime.signal);
    const otherStep = await service(
      operation,
      trigger('run-1', 3, lifetime.signal),
      lifetime.signal,
    );
    await Promise.all(otherStep.map(firstTurnPrompt));
    const latestTurns = await Promise.all(
      first.map(async (id) => (await latestAgentTurn(agentSessionDir(projectDir, id)))?.index),
    );
    expect({
      again,
      latestTurns,
      sharedWithOtherStep: otherStep.filter((id) => first.includes(id)),
    }).toEqual({ again: first, latestTurns: [1, 1], sharedWithOtherStep: [] });
  });

  const checkout: AgentSessionOperation = {
    ...operation,
    sessions: [{ prompt: 'Investigate checkout.', title: 'checkout' }],
  };

  /** The prompts that wait in the queue of `sessionId`. */
  async function queuedPrompts(sessionId: string): Promise<string[]> {
    return (await sessions.session(sessionId)).queued.map((message) => message.text);
  }

  it('gives operations that differ in effort, title, or branch their own sessions', async () => {
    const service = createAgentSessionEffectService({ sessions, enabledAgent: () => agent });
    const context = trigger('run-1', 2, lifetime.signal);
    const ids = (
      await Promise.all([
        service(checkout, context, lifetime.signal),
        service({ ...checkout, effort: 'low' }, context, lifetime.signal),
        service(
          { ...checkout, sessions: [{ prompt: 'Investigate checkout.', title: 'other' }] },
          context,
          lifetime.signal,
        ),
        service(
          checkout,
          { ...context, idempotencyKey: `${context.idempotencyKey}/then:notify` },
          lifetime.signal,
        ),
      ])
    ).flat();
    await Promise.all(ids.map(firstTurnPrompt));
    expect(new Set(ids).size).toBe(4);
  });

  it('resolves when the prompt is queued, before its turn starts', async () => {
    const drafts = Promise.withResolvers<string[]>();
    draftPaths = () => drafts.promise;
    const service = createAgentSessionEffectService({ sessions, enabledAgent: () => agent });
    const [id] = await service(checkout, trigger('run-1', 2, lifetime.signal), lifetime.signal);
    const queued = await queuedPrompts(id!);
    drafts.resolve([]);
    expect({ queued, started: await firstTurnPrompt(id!) }).toEqual({
      queued: ['Investigate checkout.'],
      started: 'Investigate checkout.',
    });
  });

  it('queues no prompt for a run cancelled before the prompt is queued', async () => {
    const held = Promise.withResolvers<Set<string>>();
    heldSessionIds = () => held.promise;
    const service = createAgentSessionEffectService({ sessions, enabledAgent: () => agent });
    const run = new AbortController();
    const pending = service(checkout, trigger('run-1', 2, run.signal), run.signal).catch(
      (error: unknown) => error,
    );
    run.abort();
    held.resolve(new Set());
    expect({
      aborted: isAbortError(await pending),
      sessions: await listAgentSessionIds(projectDir),
    }).toEqual({ aborted: true, sessions: [] });
  });

  it('leaves a prompt queued when the sessions close while its turn is prepared', async () => {
    const preparing = Promise.withResolvers<void>();
    const drafts = Promise.withResolvers<string[]>();
    draftPaths = () => {
      preparing.resolve();
      return drafts.promise;
    };
    const service = createAgentSessionEffectService({ sessions, enabledAgent: () => agent });
    const [id] = await service(checkout, trigger('run-1', 2, lifetime.signal), lifetime.signal);
    await preparing.promise;
    const closing = sessions.close();
    drafts.resolve([]);
    await closing;
    const sessionDir = agentSessionDir(projectDir, id!);
    const closed = {
      queued: (await readdir(agentQueueDir(sessionDir))).length,
      turn: await latestAgentTurn(sessionDir),
    };
    draftPaths = async () => [];
    sessions = openSessions();
    sessions.restore();
    expect({ closed, started: await firstTurnPrompt(id!) }).toEqual({
      closed: { queued: 1, turn: null },
      started: 'Investigate checkout.',
    });
  });

  it('waits on close for a turn that has claimed its prompt to start its process', async () => {
    const before = Promise.withResolvers<void>();
    spawn.before = before.promise;
    const service = createAgentSessionEffectService({ sessions, enabledAgent: () => agent });
    const [id] = await service(checkout, trigger('run-1', 2, lifetime.signal), lifetime.signal);
    const sessionDir = agentSessionDir(projectDir, id!);
    await expect.poll(() => latestAgentTurn(sessionDir), POLL).not.toBeNull();
    let closed = false;
    const closing = sessions.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    const closedBeforeSpawn = closed;
    before.resolve();
    await closing;
    sessions = openSessions();
    expect({ closedBeforeSpawn, started: await firstTurnPrompt(id!) }).toEqual({
      closedBeforeSpawn: false,
      started: 'Investigate checkout.',
    });
  });

  it('queues a prompt after the sessions close, and the next server starts its turn', async () => {
    await sessions.close();
    const service = createAgentSessionEffectService({ sessions, enabledAgent: () => agent });
    const [id] = await service(checkout, trigger('run-1', 2, lifetime.signal), lifetime.signal);
    const sessionDir = agentSessionDir(projectDir, id!);
    const closed = {
      queued: (await readdir(agentQueueDir(sessionDir))).length,
      turn: await latestAgentTurn(sessionDir),
    };
    sessions = openSessions();
    sessions.restore();
    expect({ closed, started: await firstTurnPrompt(id!) }).toEqual({
      closed: { queued: 1, turn: null },
      started: 'Investigate checkout.',
    });
  });

  it('rejects before queueing when the server has no enabled agent for the driver', async () => {
    const service = createAgentSessionEffectService({ sessions, enabledAgent: () => null });
    const error = await service(
      { ...operation, driver: 'codex' },
      trigger('run-1', 2, lifetime.signal),
      lifetime.signal,
    ).catch((caught: unknown) => caught);
    expect(AgentSessionEffectError.is(error) && { code: error.code, driver: error.driver }).toEqual(
      { code: 'agent', driver: 'codex' },
    );
  });
});
