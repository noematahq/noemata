import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentConfig } from '@noemata/app-config/config/app/agents_config.ts';
import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import type {
  PromptRequest,
  SessionDetailResponse,
  SessionStatusesResponse,
  SessionsResponse,
} from '@noemata/specs/api/agent/agent_specs.ts';
import type { AgentBlock } from '@noemata/specs/api/agent/agent_block.ts';
import type { AgentImageData } from '@noemata/specs/api/agent/agent_image.ts';
import type { AgentView } from '@noemata/specs/api/agent/agent_view.ts';
import { readServerSentEvents } from '@noemata/api-client/server_sent_events.ts';
import { AgentSessionEffectError } from '@noemata/frames/shared/effects/agent_session_errors.ts';
import type { AgentSessionOperation } from '@noemata/frames/shared/effects/agent_session_service.ts';
import { testTriggerContextValue } from '@noemata/frames/shared/effects/testing/trigger_context_value.ts';
import { startStubClickHouse, type StubClickHouse } from '../testing/stub_clickhouse.ts';
import { BASIC_AUTH, createTestAPIServer, type TestAPIServer } from '../testing/test_api_server.ts';
import { readTurnMessage } from './agent/agent_messages.ts';
import type { AgentReadResults } from './agent/agent_read_protocol.ts';
import {
  agentQueueDir,
  agentSessionDir,
  agentTurnFiles,
  latestAgentTurn,
} from './agent/agent_session_files.ts';

const FAKE_AGENT = fileURLToPath(new URL('./agent/testing/fake_agent.ts', import.meta.url));

const VIEW: AgentView = {
  title: 'Checkout',
  path: 'services/checkout',
  frame: null,
  file: null,
  open_notebook: null,
  context: null,
  meta: [],
};

describe('createAPIServer agent turns', () => {
  let clickhouse: StubClickHouse;
  let server: TestAPIServer;
  let origin: string;
  /** Sessions that a test started, stopped after the test. */
  let sessionIds: string[];

  /** The agent's directory, which holds the answers of the fake read process. */
  let agentDir: string;
  /** The events that the fake read process reports as a session's stored history. */
  let stored: AgentEvent[];

  async function storeEvents(events: AgentEvent[]): Promise<void> {
    stored = events;
    await writeFile(
      join(agentDir, 'reads.json'),
      JSON.stringify({ get_session_history: { title: 'Stored', events }, list_sessions: [] }),
    );
  }

  const headers = { authorization: BASIC_AUTH, 'content-type': 'application/json' };

  /** Sends a prompt. Without `sessionId`, the prompt starts a new session. */
  async function prompt(
    text: string,
    options: {
      sessionId?: string;
      messageId?: string;
      currentView?: AgentView;
      selection?: Partial<Pick<PromptRequest, 'model' | 'effort' | 'thinking'>>;
      blocks?: AgentBlock[];
      images?: AgentImageData[];
    } = {},
  ) {
    const sessionId = options.sessionId ?? randomUUID();
    const messageId = options.messageId ?? randomUUID();
    const response = await fetch(`${origin}/internal/agent/prompt`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        provider: 'claude_code',
        session_id: sessionId,
        message_id: messageId,
        new_session: options.sessionId === undefined,
        text,
        current_view: options.currentView,
        ...options.selection,
        blocks: options.blocks,
        images: options.images,
      }),
    });
    if (response.status === 200) {
      sessionIds.push(sessionId);
    }
    return { status: response.status, sessionId, messageId };
  }

  async function follow(message: { sessionId: string; messageId: string }, signal?: AbortSignal) {
    const response = await fetch(
      `${origin}/internal/agent/sessions/${message.sessionId}/messages/${message.messageId}/events`,
      { headers, signal },
    );
    return readServerSentEvents<AgentEvent>(response.body!);
  }

  async function allEvents(message: { sessionId: string; messageId: string }) {
    return Array.fromAsync(await follow(message));
  }

  /** The texts that the agent wrote in the turn of `message`. */
  async function texts(message: { sessionId: string; messageId: string }) {
    return (await allEvents(message)).flatMap((event) =>
      'text' in event ? [event.text.text] : [],
    );
  }

  async function detail(sessionId: string) {
    const response = await fetch(`${origin}/internal/agent/sessions/${sessionId}`, { headers });
    return (await response.json()) as SessionDetailResponse;
  }

  async function stop(sessionId: string) {
    const response = await fetch(`${origin}/internal/agent/sessions/${sessionId}/stop`, {
      method: 'POST',
      headers,
      body: '{}',
    });
    return response.json();
  }

  async function deleteSession(sessionId: string) {
    const response = await fetch(`${origin}/internal/agent/sessions/${sessionId}`, {
      method: 'DELETE',
      // The request has no body, so it sends no content type.
      headers: { authorization: BASIC_AUTH },
    });
    return { status: response.status, body: await response.json() };
  }

  async function statuses() {
    const response = await fetch(`${origin}/internal/agent/session_statuses`, { headers });
    return ((await response.json()) as SessionStatusesResponse).statuses;
  }

  async function sessions() {
    const response = await fetch(`${origin}/internal/agent/sessions`, { headers });
    return ((await response.json()) as SessionsResponse).sessions;
  }

  async function start(claudeCode: AgentConfig = {}) {
    server = await createTestAPIServer({
      clickhouseUrl: clickhouse.url,
      config: {
        agents: { claude_code: { executable_path: FAKE_AGENT, cwd: agentDir, ...claudeCode } },
      },
      agentReadsFilename: new URL('./agent/testing/fake_agent_reads.ts', import.meta.url),
      // Some tests send requests that the server refuses.
      logLevel: 'fatal',
    });
    origin = `http://127.0.0.1:${await server.listen()}`;
  }

  /** Replaces the server with one that uses `claudeCode`. */
  async function restart(claudeCode: AgentConfig) {
    await server.dispose();
    await start(claudeCode);
  }

  beforeEach(async () => {
    agentDir = await mkdtemp(join(tmpdir(), 'agent-turns-'));
    await storeEvents([]);
    sessionIds = [];
    clickhouse = await startStubClickHouse();
    await start();
  });

  afterEach(async () => {
    await Promise.all(sessionIds.map(stop));
    await server.dispose();
    await clickhouse.close();
    await rm(agentDir, { recursive: true, force: true });
  });

  it('runs a turn and streams its events from the start', async () => {
    const sent = await prompt('hello');

    expect(sent.status).toBe(200);
    expect(await allEvents(sent)).toEqual([
      { user: { prompts: [{ message_id: sent.messageId, text: 'hello' }] } },
      { system: { session_id: sent.sessionId } },
      { usage: { context_tokens: 1240 } },
      { text: { text: 'echo: hello' } },
      { context_window: { tokens: 1_000_000 } },
      {
        result: { session_id: sent.sessionId, is_error: false, total_cost_usd: 0, num_turns: 1 },
      },
    ]);
    expect(await detail(sent.sessionId)).toEqual({
      provider: 'claude_code',
      title: 'Stored',
      status: 'idle',
      // The ended turn's context usage follows the stored events.
      events: [{ usage: { context_tokens: 1240 } }, { context_window: { tokens: 1_000_000 } }],
      running: null,
      queued: [],
      selection: {},
    });
  });

  it('starts the session of a workflow step and denies a driver without an agent', async () => {
    const lifetime = new AbortController();
    const start = (driver: AgentSessionOperation['driver']) =>
      server.agentSessions(
        {
          driver,
          model: null,
          effort: null,
          sessions: [{ prompt: 'from a workflow', title: null }],
        },
        testTriggerContextValue('run-1', 0, lifetime.signal),
        lifetime.signal,
      );
    const [sessionId] = await start('claude_code');
    sessionIds.push(sessionId!);
    await expect.poll(async () => (await detail(sessionId!)).status).toBe('idle');
    const turn = await readTurnMessage(
      agentTurnFiles(agentSessionDir(server.workspace, sessionId!), 1),
    );
    const denied = await start('codex').catch((error: unknown) => error);
    expect({
      provider: (await detail(sessionId!)).provider,
      prompts: turn?.prompts.map((message) => message.text),
      denied: AgentSessionEffectError.is(denied) && denied.code,
    }).toEqual({ provider: 'claude_code', prompts: ['from a workflow'], denied: 'agent' });
  });

  it('queues the prompt of a workflow step that runs while the server closes', async () => {
    const lifetime = new AbortController();
    await server.app.close();
    const [sessionId] = await server.agentSessions(
      {
        driver: 'claude_code',
        model: null,
        effort: null,
        sessions: [{ prompt: 'from a draining workflow', title: null }],
      },
      testTriggerContextValue('run-1', 0, lifetime.signal),
      lifetime.signal,
    );
    const sessionDir = agentSessionDir(server.workspace, sessionId!);
    expect({
      queued: (await readdir(agentQueueDir(sessionDir))).length,
      turn: await latestAgentTurn(sessionDir),
    }).toEqual({ queued: 1, turn: null });
  });

  it('rejects provider-incompatible effort before accepting the prompt', async () => {
    expect((await prompt('hello', { selection: { effort: 'ultra' } })).status).toBe(400);
  });

  it('restores the model selected by the latest prompt', async () => {
    const first = await prompt('hello', { selection: { model: 'opus', effort: 'high' } });
    await allEvents(first);
    const next = await prompt('again', {
      sessionId: first.sessionId,
      selection: { model: 'haiku' },
    });
    await allEvents(next);

    expect((await detail(first.sessionId)).selection).toEqual({ model: 'haiku' });
  });

  it('reports no selection for a session without panel prompts', async () => {
    expect(await detail(randomUUID())).toMatchObject({ selection: null });
  });

  it('accepts a duplicate message ID without starting a second turn', async () => {
    const sent = await prompt('hello');
    await allEvents(sent);

    expect((await prompt('hello', sent)).status).toBe(200);

    expect(await detail(sent.sessionId)).toMatchObject({ status: 'idle', queued: [] });
    expect(await texts(sent)).toEqual(['echo: hello']);
  });

  it('keeps a turn running when its reader disconnects, until the turn is stopped', async () => {
    const sent = await prompt('wait');
    const reader = new AbortController();
    const events = await follow(sent, reader.signal);
    await events.next();
    reader.abort();
    await storeEvents([
      { user: { prompts: [{ message_id: 'earlier', text: 'wait' }] } },
      { text: { text: 'earlier reply' } },
      { user: { prompts: [{ message_id: sent.messageId, text: 'wait' }] } },
      { text: { text: 'echo: wait' } },
    ]);

    expect(await detail(sent.sessionId)).toEqual({
      provider: 'claude_code',
      title: 'Stored',
      status: 'running',
      events: stored.slice(0, 3),
      running: { message_id: sent.messageId, text: 'wait' },
      queued: [],
      selection: {},
    });
    expect(await statuses()).toEqual({ [sent.sessionId]: 'running' });

    const replayed = allEvents(sent);
    expect(await stop(sent.sessionId)).toEqual({ stopped: true });
    expect(await replayed).toEqual([
      { user: { prompts: [{ message_id: sent.messageId, text: 'wait' }] } },
      { system: { session_id: sent.sessionId } },
      { usage: { context_tokens: 1240 } },
      { text: { text: 'echo: wait' } },
    ]);
    expect((await detail(sent.sessionId)).status).toBe('idle');
    expect(await statuses()).toEqual({});
    expect(await stop(sent.sessionId)).toEqual({ stopped: false });
  });

  it('preserves an earlier answer when a running prompt repeats its text', async () => {
    const sent = await prompt('wait');
    await (await follow(sent)).next();
    // The agent has not stored the running prompt yet.
    await storeEvents([
      { user: { prompts: [{ message_id: 'earlier', text: 'wait' }] } },
      { text: { text: 'earlier reply' } },
    ]);

    expect((await detail(sent.sessionId)).events).toEqual([
      ...stored,
      { user: { prompts: [{ message_id: sent.messageId, text: 'wait' }] } },
    ]);
  });

  it('reports a turn whose process ends without a result as interrupted', async () => {
    const sent = await prompt('crash');

    expect((await allEvents(sent)).at(-1)).toEqual({
      error: { message: 'The turn ended without a result: boom' },
    });
    expect((await detail(sent.sessionId)).status).toBe('interrupted');
    expect(await statuses()).toEqual({ [sent.sessionId]: 'interrupted' });
  });

  it('includes the current view in the agent prompt', async () => {
    const sent = await prompt('hello', { currentView: VIEW });

    expect(await texts(sent)).toEqual(['echo: hello', 'view: services/checkout']);
  });

  it('includes attached blocks in the agent prompt, before the current view', async () => {
    const block: AgentBlock = {
      title: 'Latency',
      file: null,
      line: null,
      frame_id: 'services/checkout',
      block: { '@block/text': 'x' },
      warnings: [],
    };
    const sent = await prompt('hello', {
      currentView: VIEW,
      blocks: [block, { ...block, title: 'Errors' }],
    });

    expect(await texts(sent)).toEqual([
      'echo: hello',
      'blocks: Latency, Errors',
      'view: services/checkout',
    ]);
  });

  it('stores attached images in the session directory and sends them as message content', async () => {
    const sent = await prompt('what is this?', {
      images: [
        { name: 'chart.png', media_type: 'image/png', data: 'AQID' },
        { name: 'photo.jpg', media_type: 'image/jpeg', data: '/w==' },
      ],
    });

    expect(await texts(sent)).toEqual([
      'echo: what is this?',
      'images: 2 in the message, stored chart.png (3 bytes), photo.jpg (1 bytes)',
    ]);
  });

  it('returns stored prompt image references and serves images with cache revalidation', async () => {
    const sent = await prompt('what is this?', {
      images: [{ name: 'chart.png', media_type: 'image/png', data: 'AQID' }],
    });
    await allEvents(sent);
    await storeEvents([
      { user: { prompts: [{ message_id: sent.messageId, text: 'what is this?' }] } },
    ]);

    const [event] = (await detail(sent.sessionId)).events;
    const [image] = event && 'user' in event ? (event.user.prompts[0]?.images ?? []) : [];
    expect(image).toMatchObject({ name: 'chart.png', media_type: 'image/png' });

    const images = `${origin}/internal/agent/sessions/${sent.sessionId}/images`;
    const response = await fetch(`${images}/${image!.id}`, { headers });
    const etag = `"${image!.id}"`;
    expect({
      status: response.status,
      type: response.headers.get('content-type'),
      cache: response.headers.get('cache-control'),
      etag: response.headers.get('etag'),
      bytes: [...new Uint8Array(await response.arrayBuffer())],
    }).toEqual({
      status: 200,
      type: 'image/png',
      cache: 'private, no-cache',
      etag,
      bytes: [1, 2, 3],
    });
    const revalidated = await fetch(`${images}/${image!.id}`, {
      headers: { ...headers, 'if-none-match': etag },
    });
    expect({
      status: revalidated.status,
      cache: revalidated.headers.get('cache-control'),
      etag: revalidated.headers.get('etag'),
      body: await revalidated.text(),
    }).toEqual({ status: 304, cache: 'private, no-cache', etag, body: '' });
    expect((await fetch(`${images}/${sent.messageId}`, { headers })).status).toBe(404);
  });

  it('runs session prompts in send order', async () => {
    const first = await prompt('pause');
    const second = await prompt('second', { sessionId: first.sessionId });
    const third = await prompt('third', { sessionId: first.sessionId });

    expect(await detail(first.sessionId)).toMatchObject({
      status: 'running',
      running: { message_id: first.messageId, text: 'pause' },
      queued: [
        { message_id: second.messageId, text: 'second' },
        { message_id: third.messageId, text: 'third' },
      ],
    });
    // The queued prompts start as one turn, which both message IDs follow.
    expect(await Promise.all([texts(third), texts(second)])).toEqual([
      ['echo: second | third'],
      ['echo: second | third'],
    ]);
  });

  it('queues a prompt over the turn limit until a running turn ends', async () => {
    await restart({ max_concurrent_turns: 1 });
    const running = await prompt('wait');
    const queued = await prompt('hello');
    await storeEvents([{ user: { prompts: [{ message_id: 'earlier', text: 'earlier' }] } }]);

    expect(await statuses()).toEqual({
      [running.sessionId]: 'running',
      [queued.sessionId]: 'queued',
    });
    expect(await detail(queued.sessionId)).toEqual({
      provider: 'claude_code',
      title: 'Stored',
      status: 'queued',
      selection: {},
      events: stored,
      running: null,
      queued: [{ message_id: queued.messageId, text: 'hello' }],
    });
    expect((await sessions()).map(({ id, title }) => ({ id, title }))).toEqual([
      { id: queued.sessionId, title: 'hello' },
    ]);

    const events = allEvents(queued);
    await stop(running.sessionId);

    expect((await events).map((event) => Object.keys(event)[0])).toEqual([
      'user',
      'system',
      'usage',
      'text',
      'context_window',
      'result',
    ]);
    expect(await sessions()).toEqual([]);
  });

  it('deletes a session with a running turn and queued prompts', async () => {
    const running = await prompt('wait');
    await (await follow(running)).next();
    await prompt('hello', { sessionId: running.sessionId });
    expect(await detail(running.sessionId)).toMatchObject({ status: 'running', selection: {} });

    expect(await deleteSession(running.sessionId)).toEqual({
      status: 200,
      body: { session_id: running.sessionId },
    });

    expect(await detail(running.sessionId)).toMatchObject({
      status: 'idle',
      running: null,
      queued: [],
      selection: null,
    });
    expect(await statuses()).toEqual({});
    expect(await readFile(join(agentDir, 'reads.log'), 'utf8')).toContain('delete_session\n');
  });

  async function setTitle(sessionId: string, title: string) {
    const response = await fetch(`${origin}/internal/agent/sessions/${sessionId}/title`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ title }),
    });
    return { status: response.status, body: await response.json() };
  }

  it('sets a session title through the agent and rejects an empty one', async () => {
    const sessionId = randomUUID();

    expect(await setTitle(sessionId, ' checkout errors ')).toEqual({
      status: 200,
      body: { title: 'checkout errors' },
    });
    expect((await setTitle(sessionId, '  ')).status).toBe(400);
    expect(await readFile(join(agentDir, 'reads.log'), 'utf8')).toBe('rename_session\n');
  });

  it('keeps the title of a queued session until the agent stores the session', async () => {
    await restart({ max_concurrent_turns: 1 });
    const running = await prompt('wait');
    const queued = await prompt('hello');
    const titles = async () => ({
      detail: (await detail(queued.sessionId)).title,
      sessions: (await sessions()).map(({ id, title }) => ({ id, title })),
    });
    const storeReads = (reads: Partial<AgentReadResults>) =>
      writeFile(
        join(agentDir, 'reads.json'),
        JSON.stringify({ get_session_history: { title: 'Stored', events: [] }, ...reads }),
      );

    // The agent has no transcript for the queued session.
    await storeReads({ list_sessions: [], rename_session: false });
    await setTitle(queued.sessionId, 'checkout errors');
    expect(await titles()).toEqual({
      detail: 'checkout errors',
      sessions: [{ id: queued.sessionId, title: 'checkout errors' }],
    });

    const summary = {
      id: queued.sessionId,
      title: 'hello',
      provider: 'claude_code' as const,
      last_modified: 1,
    };
    await storeReads({ list_sessions: [summary], rename_session: true });
    expect((await sessions()).map(({ id, title }) => ({ id, title }))).toEqual([
      { id: queued.sessionId, title: 'checkout errors' },
    ]);
    expect(await readFile(join(agentDir, 'reads.log'), 'utf8')).toContain('rename_session\n');

    // The agent has the title, so the server no longer overrides the agent's title.
    await storeReads({ list_sessions: [{ ...summary, title: 'renamed in a terminal' }] });
    expect(await titles()).toEqual({
      detail: 'Stored',
      sessions: [{ id: queued.sessionId, title: 'renamed in a terminal' }],
    });
    await stop(running.sessionId);
  });

  it('deletes a session that has no turn files', async () => {
    const sessionId = randomUUID();
    expect(await deleteSession(sessionId)).toEqual({
      status: 200,
      body: { session_id: sessionId },
    });
  });

  it('removes queued prompts when a session stops', async () => {
    await restart({ max_concurrent_turns: 1 });
    await prompt('wait');
    const queued = await prompt('hello');

    expect(await stop(queued.sessionId)).toEqual({ stopped: true });
    expect(await allEvents(queued)).toEqual([]);
    expect((await detail(queued.sessionId)).status).toBe('idle');
  });

  it('starts a new session after its first prompt is removed', async () => {
    await restart({ max_concurrent_turns: 1 });
    const running = await prompt('wait');
    const removed = await prompt('hello');
    await stop(removed.sessionId);
    await stop(running.sessionId);

    const next = await prompt('again', { sessionId: removed.sessionId });

    expect(await texts(next)).toEqual(['echo: again']);
  });

  it('resumes an existing session for the next prompt', async () => {
    const first = await prompt('hello');
    await allEvents(first);

    const second = await prompt('again', { sessionId: first.sessionId });

    expect(await texts(second)).toEqual(['echo: again']);
  });

  it('rejects non-UUID session and message IDs', async () => {
    expect((await prompt('hello', { sessionId: '../outside' })).status).toBe(400);
    expect((await prompt('hello', { messageId: '../outside' })).status).toBe(400);
  });
});
