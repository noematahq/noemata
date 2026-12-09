import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import { AgentSessions } from '../agent_sessions.ts';
import { agentSessionDir } from '../agent_session_files.ts';
import type { EnabledAgent } from '../resolve_enabled_agent.ts';
import { AgentReadProcess } from '../agent_read_process.ts';
import { piSessionFile } from './pi_session.ts';

interface CompletionRequest {
  model: string;
  messages: {
    role: string;
    content: string | { type: string; text?: string }[];
    tool_calls?: unknown[];
  }[];
}

describe('Pi SDK agent', () => {
  let projectDir: string;
  let agent: EnabledAgent;
  let sessions: AgentSessions;
  let driver: AgentReadProcess;
  let lifetime: AbortController;
  let server: Server;
  let requests: CompletionRequest[];
  let pendingRequests: number;
  let completePending: () => void;

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), 'pi-agent-'));
    const agentDir = join(projectDir, 'config');
    await mkdir(agentDir);
    requests = [];
    pendingRequests = 0;
    server = createServer(async (request, response) => {
      const body: CompletionRequest = JSON.parse(await text(request));
      requests.push(body);
      const last = body.messages.at(-1);
      const lastText =
        typeof last?.content === 'string'
          ? last.content
          : last?.content
              .filter((part) => part.type === 'text')
              .map((part) => part.text)
              .join('');
      if (lastText === 'wait') {
        pendingRequests++;
        completePending = () => {
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.end(
            `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'finished waiting' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
          );
        };
        response.once('close', () => {
          pendingRequests--;
        });
        return;
      }
      if (lastText === 'fail') {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'fixture rejected request' } }));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta: unknown, finish: string | null = null) =>
        response.write(
          `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
        );
      if (lastText === 'read fixture') {
        chunk({
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'read-fixture',
              type: 'function',
              function: {
                name: 'read',
                arguments: JSON.stringify({ path: join(projectDir, 'fixture.txt') }),
              },
            },
          ],
        });
        chunk({}, 'tool_calls');
      } else {
        const previous = body.messages.filter((message) => message.role === 'assistant').length;
        chunk({ role: 'assistant', content: `reply ${previous}` });
        chunk({}, 'stop');
      }
      response.write(
        `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } })}\n\n`,
      );
      response.end('data: [DONE]\n\n');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP fixture address');
    }
    await Promise.all([
      writeFile(
        join(agentDir, 'models.json'),
        JSON.stringify({
          providers: {
            fixture: {
              baseUrl: `http://127.0.0.1:${address.port}/v1`,
              api: 'openai-completions',
              apiKey: 'fixture',
              models: [
                {
                  id: 'test',
                  name: 'Test',
                  reasoning: false,
                  input: ['text', 'image'],
                  contextWindow: 128000,
                  maxTokens: 2048,
                },
              ],
            },
          },
        }),
      ),
      writeFile(
        join(agentDir, 'settings.json'),
        JSON.stringify({
          defaultProvider: 'fixture',
          defaultModel: 'test',
          retry: { enabled: false },
          compaction: { enabled: false },
        }),
      ),
      writeFile(join(projectDir, 'fixture.txt'), 'fixture tool content'),
    ]);
    vi.stubEnv('PI_CODING_AGENT_DIR', agentDir);
    vi.stubEnv('PI_OFFLINE', '1');
    agent = { provider: 'pi', cwd: projectDir, projectDir, config: { max_concurrent_turns: 1 } };
    lifetime = new AbortController();
    sessions = new AgentSessions({
      projectDir,
      agents: [agent],
      workerFilename: new URL('../agent_reads.ts', import.meta.url),
      logger: SILENT_LOGGER,
      draftPaths: async () => [],
      heldSessionIds: async () => new Set(),
    });
    driver = new AgentReadProcess(new URL('../agent_reads.ts', import.meta.url), agent);
  });

  afterEach(async () => {
    await Promise.all(Object.keys(await sessions.statuses()).map((id) => sessions.stop(id)));
    sessions.close();
    lifetime.abort();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    vi.unstubAllEnvs();
    await rm(projectDir, { recursive: true, force: true });
  });

  const submit = async (sessionId: string, prompt: string, newSession: boolean, images = false) => {
    const messageId = randomUUID();
    await sessions.submit(agent, {
      sessionId,
      messageId,
      newSession,
      text: prompt,
      model: 'fixture/test',
      ...(images && {
        images: [
          {
            name: 'pixel.png',
            media_type: 'image/png',
            data: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==',
          },
        ],
      }),
    });
    return messageId;
  };
  const follow = async (sessionId: string, messageId: string) => {
    const events: AgentEvent[] = [];
    await sessions.follow(sessionId, messageId, lifetime.signal, (event) => {
      events.push(event);
    });
    return events;
  };

  it('uses the real SDK for models, tools, images, native resume, history and deletion', async () => {
    expect(await driver.listModels(lifetime.signal)).toMatchObject({
      models: expect.arrayContaining([{ name: 'fixture/test', label: 'Test (fixture)' }]),
      default_model: { label: 'Test (fixture)' },
    });
    agent.config.default_effort = 'none';
    const id = randomUUID();
    const first = await follow(id, await submit(id, 'read fixture', true));
    expect(await sessions.selection(id)).toMatchObject({ effort: 'none' });
    expect(first).toContainEqual({
      tool_use: {
        id: 'read-fixture',
        name: 'read',
        input: { path: join(projectDir, 'fixture.txt') },
      },
    });
    expect(first).toContainEqual({
      tool_result: { tool_use_id: 'read-fixture', is_error: false, text: 'fixture tool content' },
    });
    expect(first).toContainEqual({ text: { text: 'reply 1' } });
    expect(first).toContainEqual({ result: { session_id: id, is_error: false, num_turns: 2 } });
    const native = piSessionFile(agentSessionDir(projectDir, id));
    const header = (await readFile(native, 'utf8')).split('\n')[0];
    await follow(id, await submit(id, 'again', false, true));
    expect((await readFile(native, 'utf8')).split('\n')[0]).toBe(header);
    expect(requests.at(-1)?.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'tool',
          content: expect.stringContaining('fixture tool content'),
        }),
        expect.objectContaining({
          role: 'user',
          content: expect.arrayContaining([expect.objectContaining({ type: 'image_url' })]),
        }),
      ]),
    );
    expect(
      (await driver.getSessionHistory(id, lifetime.signal)).events.filter(
        (event) => 'user' in event,
      ),
    ).toHaveLength(2);
    expect(await driver.renameSession(id, 'Pi conversation', lifetime.signal)).toBe(true);
    expect(await driver.listSessions(lifetime.signal)).toEqual([
      { provider: 'pi', id, title: 'Pi conversation', last_modified: expect.any(Number) },
    ]);
    await sessions.delete(id, lifetime.signal, () => driver.deleteSession(id, lifetime.signal));
    await expect(readFile(native)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await driver.listSessions(lifetime.signal)).toEqual([]);
  }, 30000);

  it('finds no login problem for a provider with an API key', async () => {
    expect(await driver.checkLogin(lifetime.signal)).toBeNull();
  });

  it('reports API errors and can resume after cancellation', async () => {
    const id = randomUUID();
    const failed = await follow(id, await submit(id, 'fail', true));
    expect(failed).toContainEqual({
      error: { message: expect.stringContaining('fixture rejected request') },
    });
    expect(failed).toContainEqual({ result: { session_id: id, is_error: true, num_turns: 1 } });
    await submit(id, 'wait', false);
    await expect.poll(() => pendingRequests, { timeout: 15000 }).toBe(1);
    await sessions.stop(id);
    await expect.poll(() => pendingRequests).toBe(0);
    const resumed = await follow(id, await submit(id, 'resumed', false));
    expect(resumed).toContainEqual({ result: { session_id: id, is_error: false, num_turns: 1 } });
  }, 30000);
  it.each(['interrupt', 'complete'] as const)(
    'removes queued prompts and sends the rest together after %s',
    async (action) => {
      const id = randomUUID();
      const running = await submit(id, 'wait', true);
      await expect.poll(() => pendingRequests, { timeout: 15000 }).toBe(1);
      const removed = await submit(id, 'discard this', false);
      const first = await submit(id, 'first queued', false, true);
      const second = await submit(id, 'second queued', false);
      expect(await sessions.removeQueued(id, removed)).toBe(true);
      expect((await sessions.session(id)).queued.map((prompt) => prompt.message_id)).toEqual([
        first,
        second,
      ]);
      if (action === 'interrupt') {
        expect(await sessions.interrupt(id)).toBe(true);
      } else {
        completePending();
      }
      const events = await follow(id, first);
      await follow(id, running);
      expect(events.filter((event) => 'user' in event)).toEqual([
        {
          user: {
            prompts: [
              {
                message_id: first,
                text: expect.stringContaining('first queued'),
                images: [expect.objectContaining({ name: 'pixel.png' })],
              },
              { message_id: second, text: 'second queued' },
            ],
          },
        },
      ]);
      expect(events).toContainEqual({ context_window: { tokens: 128000 } });
      expect(events).toContainEqual({ usage: { context_tokens: 110 } });
      expect(requests).toHaveLength(2);
      expect(requests.at(-1)?.messages.at(-1)).toMatchObject({
        role: 'user',
        content: expect.arrayContaining([
          { type: 'text', text: expect.stringMatching(/first queued[\s\S]*second queued/) },
          expect.objectContaining({ type: 'image_url' }),
        ]),
      });
      const history = await driver.getSessionHistory(id, lifetime.signal);
      expect(history.events.filter((event) => 'user' in event)).toEqual([
        { user: { prompts: [{ message_id: running, text: 'wait' }] } },
        ...events.filter((event) => 'user' in event),
      ]);
      expect(await sessions.withActivity(id, history.events)).toContainEqual({
        usage: { context_tokens: 110 },
      });
      expect(await sessions.interrupt(id)).toBe(false);
    },
    30000,
  );
});
