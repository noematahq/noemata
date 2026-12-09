import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { agentActivityFile, serializeAgentActivity } from './agent_activity.ts';
import {
  agentCreatedFile,
  agentImageFile,
  agentImagesDir,
  agentQueueDir,
  agentQueuedMessageFile,
  agentSessionDir,
  agentTurnFiles,
  exists,
  isProcessAlive,
  runningTurnPID,
} from './agent_session_files.ts';
import { AgentSessions, type AgentPrompt } from './agent_sessions.ts';
import { AgentSnapshots } from './agent_snapshots.ts';
import type { EnabledAgent } from './resolve_enabled_agent.ts';

const MESSAGE_A = '00000000-0000-4000-8000-00000000000a';
const MESSAGE_B = '00000000-0000-4000-8000-00000000000b';
/** The draft files of the test project. */
const DRAFT_PATHS = ['page.md', 'new.md'];
const FAKE_AGENT = fileURLToPath(new URL('./testing/fake_agent.ts', import.meta.url));
/**
 * Allow session file operations and fake agent processes up to 5 s to settle.
 */
const POLL = { timeout: 5_000 };

/** Resolves the executable when the test releases it. */
const executable = vi.hoisted(() => ({ release: Promise.withResolvers<void>() }));

vi.mock('./claude_code/resolve_claude_executable.ts', () => ({
  resolveClaudeExecutable: async (path: string) => {
    await executable.release.promise;
    return path;
  },
}));

describe('AgentSessions', () => {
  let projectDir: string;
  let sessions: AgentSessions;
  let agent: EnabledAgent;
  /** The sessions that another process holds. */
  let held: Set<string>;

  beforeEach(async () => {
    executable.release = Promise.withResolvers<void>();
    held = new Set();
    projectDir = await mkdtemp(join(tmpdir(), 'agent-sessions-'));
    agent = {
      provider: 'claude_code',
      projectDir,
      config: { executable_path: FAKE_AGENT },
      cwd: projectDir,
    };
    sessions = new AgentSessions({
      projectDir,
      logger: SILENT_LOGGER,
      agents: [agent],
      workerFilename: new URL('./agent_reads.ts', import.meta.url),
      draftPaths: async () => DRAFT_PATHS,
      heldSessionIds: async () => held,
    });
  });

  afterEach(async () => {
    await sessions.close();
    await rm(projectDir, { recursive: true, force: true });
  });

  const SESSION = '00000000-0000-4000-8000-000000000001';

  function prompt(text: string, messageId: string): AgentPrompt {
    return { sessionId: SESSION, messageId, newSession: true, text };
  }

  async function texts(messageId: string): Promise<string[]> {
    const found: string[] = [];
    await sessions.follow(SESSION, messageId, new AbortController().signal, (event) => {
      if ('text' in event) {
        found.push(event.text.text);
      }
    });
    return found;
  }

  it('stores default effort and lets an explicit prompt override it', async () => {
    agent.config.default_effort = 'high';
    agent.config.models = [
      { name: 'reasoning', label: 'Reasoning', effort_levels: ['low', 'high'] },
    ];
    executable.release.resolve();
    await sessions.submit(agent, { ...prompt('first', MESSAGE_A), model: 'reasoning' });
    await texts(MESSAGE_A);
    expect(await sessions.selection(SESSION)).toEqual({ model: 'reasoning', effort: 'high' });
    await sessions.submit(agent, { ...prompt('second', MESSAGE_B), effort: 'low' });
    await texts(MESSAGE_B);
    expect(await sessions.selection(SESSION)).toEqual({ effort: 'low' });
  });

  it.each([undefined, [], ['low']] as const)(
    'omits default effort outside the selected model capabilities %j',
    async (effort_levels) => {
      agent.config.default_effort = 'high';
      agent.config.models = [
        {
          name: 'limited',
          label: 'Limited',
          effort_levels: effort_levels ? [...effort_levels] : undefined,
        },
      ];
      executable.release.resolve();
      await sessions.submit(agent, { ...prompt('first', MESSAGE_A), model: 'limited' });
      await texts(MESSAGE_A);
      expect(await sessions.selection(SESSION)).toEqual({ model: 'limited' });
      await expect(
        sessions.submit(agent, {
          ...prompt('second', MESSAGE_B),
          model: 'limited',
          effort: 'high',
        }),
      ).rejects.toThrow('Model limited does not support effort high');
    },
  );

  it('does not start a prompt stopped during command preparation', async () => {
    const sessionDir = agentSessionDir(projectDir, SESSION);
    const submitted = sessions.submit(agent, prompt('wait', MESSAGE_A));
    await expect.poll(() => exists(agentQueuedMessageFile(sessionDir, MESSAGE_A)), POLL).toBe(true);

    expect(await sessions.stop(SESSION)).toBe(true);
    executable.release.resolve();
    await submitted;

    expect(await sessions.session(SESSION)).toEqual({ status: 'idle', running: null, queued: [] });
    expect(await exists(agentTurnFiles(sessionDir, 1).pid)).toBe(false);
    expect(await texts(MESSAGE_A)).toEqual([]);
  });

  it('starts a replacement prompt when stop races with command preparation', async () => {
    const sessionDir = agentSessionDir(projectDir, SESSION);
    const submitted = sessions.submit(agent, prompt('wait', MESSAGE_A));
    await expect.poll(() => exists(agentQueuedMessageFile(sessionDir, MESSAGE_A)), POLL).toBe(true);
    await sessions.stop(SESSION);

    const replaced = sessions.submit(agent, prompt('hello', MESSAGE_B));
    executable.release.resolve();
    await Promise.all([submitted, replaced]);

    expect(await texts(MESSAGE_B)).toEqual(['echo: hello']);
    expect(await texts(MESSAGE_A)).toEqual([]);
  });

  it('refuses a prompt and keeps queued prompts while another process holds the session', async () => {
    const sessionDir = agentSessionDir(projectDir, SESSION);
    executable.release.resolve();
    held.add(SESSION);
    await expect(sessions.submit(agent, prompt('hello', MESSAGE_A))).rejects.toThrow(
      'open in Claude Desktop or a terminal',
    );

    // A prompt queued before the other process took the session over.
    await mkdir(agentQueueDir(sessionDir), { recursive: true });
    await writeFile(agentCreatedFile(sessionDir), '');
    await writeFile(
      agentQueuedMessageFile(sessionDir, MESSAGE_B),
      JSON.stringify({ message_id: MESSAGE_B, text: 'hello', queued_at: Date.now() }),
    );
    sessions.restore();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect((await sessions.session(SESSION)).status).toBe('queued');
    expect(await exists(agentTurnFiles(sessionDir, 1).pid)).toBe(false);

    held.delete(SESSION);
    await expect.poll(async () => (await sessions.session(SESSION)).status, POLL).toBe('idle');
    expect(await texts(MESSAGE_B)).toEqual(['echo: hello']);
  });

  it('deletes session files after the running turn ends', async () => {
    const sessionDir = agentSessionDir(projectDir, SESSION);
    executable.release.resolve();
    await sessions.submit(agent, prompt('wait', MESSAGE_A));
    await expect.poll(async () => (await sessions.session(SESSION)).status, POLL).toBe('running');
    const pid = await runningTurnPID(agentTurnFiles(sessionDir, 1));

    await sessions.delete(SESSION, new AbortController().signal, async () => {});

    expect(await exists(sessionDir)).toBe(false);
    expect(isProcessAlive(pid!)).toBe(false);
    expect(await sessions.session(SESSION)).toEqual({ status: 'idle', running: null, queued: [] });
  });

  it('writes a command after its tool call when it follows a turn', async () => {
    const sessionDir = agentSessionDir(projectDir, SESSION);
    const turn = agentTurnFiles(sessionDir, 1);
    const line = (message: object) => `${JSON.stringify(message)}\n`;
    const toolUse = line({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: {} }] },
    });
    const result = { session_id: SESSION, is_error: false, total_cost_usd: 0, num_turns: 1 };
    const command = { id: 'command-1', argv: ['validate'], exit_code: 0, duration_ms: 12 };
    await mkdir(sessionDir, { recursive: true });
    await Promise.all([
      writeFile(turn.message, JSON.stringify({ message_id: MESSAGE_A, text: 'hi', queued_at: 1 })),
      writeFile(turn.events, toolUse + line({ type: 'result', ...result })),
      writeFile(
        agentActivityFile(sessionDir),
        serializeAgentActivity({
          at: 1,
          turn: 1,
          events_offset: Buffer.byteLength(toolUse),
          command,
        }),
      ),
    ]);
    const events: unknown[] = [];

    await sessions.follow(SESSION, MESSAGE_A, new AbortController().signal, (event) =>
      events.push(event),
    );

    expect(events).toEqual([
      { user: { prompts: [{ message_id: MESSAGE_A, text: 'hi' }] } },
      { tool_use: { id: 'tool-1', name: 'Bash', input: {} } },
      { result },
      { command: { ...command, tool_use_id: 'tool-1' } },
    ]);
  });

  it('adds stored prompt images to the first user event and finds their files', async () => {
    const sessionDir = agentSessionDir(projectDir, SESSION);
    const imageId = '99999999-2222-4333-8444-555555555555';
    const path = agentImageFile(sessionDir, imageId, 'image/png');
    await mkdir(agentImagesDir(sessionDir), { recursive: true });
    await Promise.all([
      writeFile(path, 'png bytes'),
      writeFile(
        agentTurnFiles(sessionDir, 1).message,
        JSON.stringify({
          message_id: MESSAGE_A,
          text: 'look',
          queued_at: 1,
          images: [{ name: 'chart.png', media_type: 'image/png', path }],
        }),
      ),
    ]);
    const user = { prompts: [{ message_id: MESSAGE_A, text: 'look' }] };

    expect(
      await sessions.withActivity(SESSION, [
        { user },
        { user },
        { user: { prompts: [{ message_id: 'other', text: '' }] } },
      ]),
    ).toEqual([
      {
        user: {
          prompts: [
            {
              message_id: MESSAGE_A,
              text: 'look',
              images: [{ id: imageId, name: 'chart.png', media_type: 'image/png' }],
            },
          ],
        },
      },
      { user },
      { user: { prompts: [{ message_id: 'other', text: '' }] } },
    ]);
    expect(await sessions.image(SESSION, imageId)).toEqual({ path, media_type: 'image/png' });
    expect(await sessions.image(SESSION, MESSAGE_A)).toBeNull();
  });

  it('reports the draft files that changed between the start and the end of a turn', async () => {
    const sessionDir = agentSessionDir(projectDir, SESSION);
    const turn = agentTurnFiles(sessionDir, 1);
    const { signal } = new AbortController();
    const result = { session_id: SESSION, is_error: false, total_cost_usd: 0, num_turns: 1 };
    await mkdir(sessionDir, { recursive: true });
    await writeFile(join(projectDir, 'page.md'), 'before\n');
    await Promise.all([
      writeFile(turn.message, JSON.stringify({ message_id: MESSAGE_A, text: 'hi', queued_at: 1 })),
      writeFile(turn.events, `${JSON.stringify({ type: 'result', ...result })}\n`),
      writeFile(turn.before, await new AgentSnapshots(projectDir).snapshot(DRAFT_PATHS, signal)),
    ]);
    await Promise.all([
      writeFile(join(projectDir, 'page.md'), 'after\n'),
      writeFile(join(projectDir, 'new.md'), 'new\n'),
    ]);
    const events: unknown[] = [];

    await sessions.follow(SESSION, MESSAGE_A, signal, (event) => events.push(event));
    // An edit after the turn ended is not part of the turn's changes.
    await writeFile(join(projectDir, 'page.md'), 'later\n');

    const fileChanges = {
      file_changes: {
        turn: 1,
        files: [
          { path: 'new.md', kind: 'added' },
          { path: 'page.md', kind: 'modified' },
        ],
      },
    };
    expect(events).toEqual([
      { user: { prompts: [{ message_id: MESSAGE_A, text: 'hi' }] } },
      { result },
      fileChanges,
    ]);
    const prompt = { user: { prompts: [{ message_id: MESSAGE_A, text: 'hi' }] } };
    expect(await sessions.withActivity(SESSION, [prompt])).toEqual([prompt, fileChanges]);
    expect({
      page: await sessions.fileVersions(SESSION, 1, 'page.md', signal),
      added: await sessions.fileVersions(SESSION, 1, 'new.md', signal),
      unknownTurn: await sessions.fileVersions(SESSION, 2, 'page.md', signal),
    }).toEqual({
      page: { before: 'before\n', after: 'after\n' },
      added: { before: null, after: 'new\n' },
      unknownTurn: null,
    });
  });

  it('reports a turn whose process cannot start as interrupted', async () => {
    executable.release.resolve();
    const missing: EnabledAgent = {
      provider: 'claude_code',
      projectDir,
      config: { executable_path: join(projectDir, 'missing') },
      cwd: projectDir,
    };
    await sessions.submit(missing, prompt('hello', MESSAGE_A));
    const events: unknown[] = [];

    await sessions.follow(SESSION, MESSAGE_A, new AbortController().signal, (event) =>
      events.push(event),
    );

    expect((await sessions.session(SESSION)).status).toBe('interrupted');
    expect(events).toEqual([
      { user: { prompts: [{ message_id: MESSAGE_A, text: 'hello' }] } },
      { error: { message: expect.stringContaining('The turn ended without a result: ') } },
    ]);
  });

  it('answers the prompts that waited together in one turn and reports its usage', async () => {
    const sessionDir = agentSessionDir(projectDir, SESSION);
    executable.release.resolve();
    // Two prompts queued before a turn slot was free.
    await mkdir(agentQueueDir(sessionDir), { recursive: true });
    await writeFile(agentCreatedFile(sessionDir), '');
    await Promise.all(
      [
        [MESSAGE_A, 'first', 1],
        [MESSAGE_B, 'second', 2],
      ].map(([id, text, queued_at]) =>
        writeFile(
          agentQueuedMessageFile(sessionDir, String(id)),
          JSON.stringify({ message_id: id, text, queued_at, effort: 'high' }),
        ),
      ),
    );
    sessions.restore();
    const events: unknown[] = [];

    await sessions.follow(SESSION, MESSAGE_A, new AbortController().signal, (event) =>
      events.push(event),
    );

    expect(events).toEqual([
      {
        user: {
          prompts: [
            { message_id: MESSAGE_A, text: 'first' },
            { message_id: MESSAGE_B, text: 'second' },
          ],
        },
      },
      { system: { session_id: SESSION } },
      { usage: { context_tokens: 1240 } },
      { text: { text: 'echo: first | second' } },
      { context_window: { tokens: 1_000_000 } },
      { result: { session_id: SESSION, is_error: false, total_cost_usd: 0, num_turns: 1 } },
    ]);
    expect(await exists(agentTurnFiles(sessionDir, 2).message)).toBe(false);
    expect(await sessions.selection(SESSION)).toEqual({ effort: 'high' });
    // Provider history stores merged prompts under the first ID; the turn file restores each ID.
    expect(
      await sessions.withActivity(SESSION, [
        { user: { prompts: [{ message_id: MESSAGE_A, text: 'first' }] } },
      ]),
    ).toEqual([
      {
        user: {
          prompts: [
            { message_id: MESSAGE_A, text: 'first' },
            { message_id: MESSAGE_B, text: 'second' },
          ],
        },
      },
      { usage: { context_tokens: 1240 } },
      { context_window: { tokens: 1_000_000 } },
    ]);
  });

  it('removes one queued prompt and keeps the others', async () => {
    const sessionDir = agentSessionDir(projectDir, SESSION);
    executable.release.resolve();
    await sessions.submit(agent, prompt('wait', MESSAGE_A));
    await expect.poll(async () => (await sessions.session(SESSION)).status, POLL).toBe('running');
    await sessions.submit(agent, { ...prompt('hello', MESSAGE_B), newSession: false });

    expect(await sessions.removeQueued(SESSION, MESSAGE_B)).toBe(true);
    expect(await sessions.removeQueued(SESSION, MESSAGE_B)).toBe(false);

    expect((await sessions.session(SESSION)).queued).toEqual([]);
    expect(await exists(agentQueuedMessageFile(sessionDir, MESSAGE_B))).toBe(false);
    await sessions.stop(SESSION);
  });

  it('interrupts the running turn and starts the queued prompt', async () => {
    const sessionDir = agentSessionDir(projectDir, SESSION);
    executable.release.resolve();
    await sessions.submit(agent, prompt('wait', MESSAGE_A));
    await expect
      .poll(() => readFile(agentTurnFiles(sessionDir, 1).events, 'utf8').catch(() => ''))
      .toContain('echo: wait');
    await sessions.submit(agent, { ...prompt('hello', MESSAGE_B), newSession: false });

    expect(await sessions.interrupt(SESSION)).toBe(true);

    expect(await texts(MESSAGE_A)).toEqual(['echo: wait']);
    expect(await texts(MESSAGE_B)).toEqual(['echo: hello']);
    expect(await exists(agentTurnFiles(sessionDir, 2).message)).toBe(true);
    expect(await sessions.interrupt(SESSION)).toBe(false);
  });
});
