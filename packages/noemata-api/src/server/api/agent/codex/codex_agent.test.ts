import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CodexAgentConfig } from '@noemata/app-config/config/app/agents_config.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import { AgentSessions } from '../agent_sessions.ts';
import { agentSessionDir } from '../agent_session_files.ts';
import { bindSessionProvider, readSessionProvider } from '../agent_session_provider.ts';
import type { EnabledAgent } from '../resolve_enabled_agent.ts';
import { CodexDriver } from './codex_driver.ts';
import { readCodexThread } from './codex_session.ts';

const executable = fileURLToPath(new URL('../testing/fake_codex.ts', import.meta.url));
const workerFilename = new URL('../agent_reads.ts', import.meta.url);

describe('Codex agent', () => {
  let projectDir: string;
  let agent: EnabledAgent;
  let sessions: AgentSessions;
  let lifetime: AbortController;
  let driver: CodexDriver;
  const createSessions = () =>
    new AgentSessions({
      projectDir,
      agents: [agent],
      workerFilename,
      logger: SILENT_LOGGER,
      draftPaths: async () => [],
      heldSessionIds: async () => new Set(),
    });
  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), 'codex-agent-'));
    agent = {
      provider: 'codex',
      cwd: projectDir,
      projectDir,
      config: { executable_path: executable, max_concurrent_turns: 1 },
    };
    lifetime = new AbortController();
    sessions = createSessions();
    driver = new CodexDriver(agent);
  });
  afterEach(async () => {
    await Promise.all(Object.keys(await sessions.statuses()).map((id) => sessions.stop(id)));
    sessions.close();
    lifetime.abort();
    await rm(projectDir, { recursive: true, force: true });
  });
  const follow = async (sessionId: string, messageId: string) => {
    const events: AgentEvent[] = [];
    await sessions.follow(sessionId, messageId, lifetime.signal, (event) => {
      events.push(event);
    });
    return events;
  };
  const submit = async (sessionId: string, text: string, newSession = true) => {
    const messageId = randomUUID();
    await sessions.submit(agent, { sessionId, messageId, newSession, text });
    return messageId;
  };

  it('loads every model page without replacing the default selector value', async () => {
    expect(await driver.listModels(lifetime.signal)).toEqual({
      models: [
        { name: 'large', label: 'Large', effort_levels: ['low', 'high'] },
        { name: 'small', label: 'Small', effort_levels: ['low', 'high'] },
      ],
      default_model: { label: 'Large', effort_levels: ['low', 'high'] },
    });
  });

  it('reports a login problem from account/read with a token refresh', async () => {
    expect(await driver.checkLogin(lifetime.signal)).toBeNull();
    await writeFile(join(projectDir, 'codex-logged-out'), '');
    expect(await driver.checkLogin(lifetime.signal)).toEqual({
      message: 'Codex is not signed in, or its login has expired and could not be refreshed.',
    });
    const requests = (await readFile(join(projectDir, 'codex-rpc.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((request) => request.method === 'account/read');
    expect(requests.map((request) => request.params)).toEqual([
      { refreshToken: true },
      { refreshToken: true },
    ]);
  });

  it('reports an unauthorized turn as login_required', async () => {
    const sessionId = randomUUID();
    const events = await follow(sessionId, await submit(sessionId, 'unauthorized'));
    expect(events.filter((event) => 'login_required' in event || 'result' in event)).toEqual([
      { login_required: { message: 'Your access token could not be refreshed.' } },
      { result: { session_id: sessionId, is_error: true, num_turns: 1 } },
    ]);
  });

  it('starts and resumes the same native thread, restores history, renames and deletes it', async () => {
    const sessionId = randomUUID();
    const first = await submit(sessionId, 'hello');
    const events = await follow(sessionId, first);
    const native = await readCodexThread(agentSessionDir(projectDir, sessionId));
    expect(native).not.toBe(sessionId);
    expect(events.filter((event) => 'text' in event || 'result' in event)).toEqual([
      { text: { text: 'echo: hello' } },
      { result: { session_id: sessionId, is_error: false, num_turns: 1 } },
    ]);
    expect(await follow(sessionId, await submit(sessionId, 'again', false))).toContainEqual({
      text: { text: 'echo: again' },
    });
    const requests = (await readFile(join(projectDir, 'codex-rpc.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(
      requests
        .filter((request) => request.method === 'thread/resume')
        .map((request) => request.params.threadId),
    ).toEqual([native]);
    expect(
      requests.find((request) => request.method === 'thread/start').params.config
        .shell_environment_policy.set,
    ).toEqual({ NOEMATA_AGENT_SESSION_ID: sessionId, NOEMATA_PROJECT_DIR: projectDir });
    expect(
      (await driver.getSessionHistory(sessionId, lifetime.signal)).events.filter(
        (event) => 'user' in event,
      ),
    ).toEqual([
      { user: { prompts: [{ message_id: first, text: 'hello' }] } },
      {
        user: {
          prompts: [
            {
              message_id: requests.filter((request) => request.method === 'turn/start')[1].params
                .clientUserMessageId,
              text: 'again',
            },
          ],
        },
      },
    ]);
    expect(await driver.renameSession(sessionId, 'Named', lifetime.signal)).toBe(true);
    expect(await driver.listSessions(lifetime.signal)).toEqual([
      { provider: 'codex', id: sessionId, title: 'Named', last_modified: expect.any(Number) },
    ]);
    await sessions.delete(sessionId, lifetime.signal, () =>
      driver.deleteSession(sessionId, lifetime.signal),
    );
    expect(await driver.listSessions(lifetime.signal)).toEqual([]);
  });

  it.each<{
    config: CodexAgentConfig;
    sandbox: string | undefined;
    permissions?: string;
    workspace: { network_access: boolean; writable_roots: string[] } | null;
  }>([
    {
      config: {},
      sandbox: 'workspace-write',
      workspace: { network_access: true, writable_roots: [] },
    },
    {
      config: {
        sandbox_workspace_write: { network_access: false, writable_roots: ['/tmp/output'] },
      },
      sandbox: 'workspace-write',
      workspace: { network_access: false, writable_roots: ['/tmp/output'] },
    },
    {
      config: { permission_profile: 'git-write' },
      sandbox: undefined,
      permissions: 'git-write',
      workspace: null,
    },
    { config: { sandbox_mode: 'read-only' }, sandbox: 'read-only', workspace: null },
    {
      config: {
        sandbox_mode: 'read-only',
        approval_policy: 'on-request',
        approvals_reviewer: 'auto_review',
      },
      sandbox: 'read-only',
      workspace: null,
    },
    {
      config: {
        permission_profile: 'git-write',
        approval_policy: {
          granular: {
            sandbox_approval: true,
            rules: false,
            mcp_elicitations: false,
            request_permissions: true,
          },
        },
        approvals_reviewer: 'auto_review',
      },
      sandbox: undefined,
      permissions: 'git-write',
      workspace: null,
    },
    {
      config: { sandbox_mode: 'danger-full-access' },
      sandbox: 'danger-full-access',
      workspace: null,
    },
  ])(
    'passes sandbox settings on start and resume: $sandbox',
    async ({ config, sandbox, permissions, workspace }) => {
      agent.config = { ...config, executable_path: executable, max_concurrent_turns: 1 };
      const sessionId = randomUUID();
      await follow(sessionId, await submit(sessionId, 'start'));
      await follow(sessionId, await submit(sessionId, 'resume', false));
      const requests = (await readFile(join(projectDir, 'codex-rpc.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(
        requests
          .filter((request) => ['thread/start', 'thread/resume'].includes(request.method))
          .map((request) => ({
            method: request.method,
            sandbox: request.params.sandbox,
            permissions: request.params.permissions,
            approvalPolicy: request.params.approvalPolicy,
            approvalsReviewer: request.params.approvalsReviewer,
            workspace: request.params.config.sandbox_workspace_write ?? null,
          })),
      ).toEqual(
        ['thread/start', 'thread/resume'].map((method) => ({
          method,
          sandbox,
          permissions,
          approvalPolicy: config.approval_policy ?? 'never',
          approvalsReviewer: config.approvals_reviewer ?? 'user',
          workspace,
        })),
      );
    },
  );

  it('keeps a running worker across server teardown and resumes after cancellation', async () => {
    const sessionId = randomUUID();
    await submit(sessionId, 'wait');
    const second = await submit(sessionId, 'next', false);
    await expect.poll(() => readCodexThread(agentSessionDir(projectDir, sessionId))).not.toBeNull();
    sessions.close();
    sessions = createSessions();
    sessions.restore();
    expect((await sessions.session(sessionId)).status).toBe('running');
    // Stopping intentionally drops the queued prompt as well.
    await sessions.stop(sessionId);
    await expect.poll(() => sessions.statuses()).toEqual({});
    expect(await follow(sessionId, second)).toEqual([]);
    expect(await follow(sessionId, await submit(sessionId, 'resumed', false))).toContainEqual({
      text: { text: 'echo: resumed' },
    });
  });

  it("passes images and uses the fast model's lowest supported effort", async () => {
    const sessionId = randomUUID();
    const messageId = randomUUID();
    await sessions.submit(agent, {
      sessionId,
      messageId,
      newSession: true,
      text: 'image',
      model: 'small',
      thinking: false,
      images: [{ name: 'pixel.png', media_type: 'image/png', data: 'aGVsbG8=' }],
    });
    await follow(sessionId, messageId);
    const requests = (await readFile(join(projectDir, 'codex-rpc.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(requests.find((request) => request.method === 'turn/start').params).toMatchObject({
      clientUserMessageId: messageId,
      model: 'small',
      effort: 'low',
      input: [
        { type: 'image', url: 'data:image/png;base64,aGVsbG8=' },
        { type: 'text', text: expect.stringContaining('image'), text_elements: [] },
      ],
    });
  });

  it('restores the fast model selection and explicitly returns to the default model', async () => {
    const sessionId = randomUUID();
    const messageId = randomUUID();
    await sessions.submit(agent, {
      sessionId,
      messageId,
      newSession: true,
      text: 'fast',
      model: 'small',
      thinking: false,
    });
    await follow(sessionId, messageId);
    expect(await sessions.selection(sessionId)).toEqual({ model: 'small' });
    await follow(sessionId, await submit(sessionId, 'default', false));
    expect(await sessions.selection(sessionId)).toEqual({});
    const requests = (await readFile(join(projectDir, 'codex-rpc.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(
      requests
        .filter((request) => request.method === 'turn/start')
        .map((request) => request.params.model),
    ).toEqual(['small', 'large']);
    expect(requests.find((request) => request.method === 'thread/resume').params.model).toBe(
      'large',
    );
  });

  it('restores a queued fast model selection', async () => {
    const sessionId = randomUUID();
    await submit(sessionId, 'wait');
    await sessions.submit(agent, {
      sessionId,
      messageId: randomUUID(),
      newSession: false,
      text: 'fast',
      model: 'small',
      thinking: false,
    });
    expect(await sessions.selection(sessionId)).toEqual({ model: 'small' });
  });

  it('does not spend Claude Code slots on running Codex turns', async () => {
    const codex = randomUUID();
    await submit(codex, 'wait');
    const queued = randomUUID();
    await submit(queued, 'next');
    expect((await sessions.session(queued)).status).toBe('queued');
    const claude = randomUUID();
    const messageId = randomUUID();
    await sessions.submit(
      {
        ...agent,
        provider: 'claude_code',
        config: {
          executable_path: fileURLToPath(new URL('../testing/fake_agent.ts', import.meta.url)),
          max_concurrent_turns: 1,
        },
      },
      { sessionId: claude, messageId, newSession: true, text: 'hello' },
    );
    expect(await follow(claude, messageId)).toContainEqual({ text: { text: 'echo: hello' } });
    expect((await sessions.session(queued)).status).toBe('queued');
    await sessions.stop(codex);
    await sessions.stop(queued);
  });

  it('reports an app-server crash as an interrupted turn', async () => {
    const sessionId = randomUUID();
    expect(await follow(sessionId, await submit(sessionId, 'crash'))).toContainEqual({
      error: { message: expect.stringContaining('exited (7)') },
    });
    expect((await sessions.session(sessionId)).status).toBe('interrupted');
  });

  it('claims a provider atomically and rejects changes even with new_session', async () => {
    const sessionId = randomUUID();
    const dir = agentSessionDir(projectDir, sessionId);
    const claims = await Promise.allSettled([
      bindSessionProvider(dir, 'codex'),
      bindSessionProvider(dir, 'claude_code'),
    ]);
    expect(claims.map((claim) => claim.status).sort()).toEqual(['fulfilled', 'rejected']);
    const provider = await readSessionProvider(dir);
    await Promise.all(Array.from({ length: 8 }, () => bindSessionProvider(dir, provider)));
    expect(await readSessionProvider(dir)).toBe(provider);
    await expect(
      sessions.submit(
        { ...agent, config: {}, provider: provider === 'codex' ? 'claude_code' : 'codex' },
        { sessionId, messageId: randomUUID(), text: 'hello', newSession: true },
      ),
    ).rejects.toThrow('cannot change');
  });
});
