import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startStubClickHouse, type StubClickHouse } from '../testing/stub_clickhouse.ts';
import { BASIC_AUTH, createTestAPIServer, type TestAPIServer } from '../testing/test_api_server.ts';

const HELD_SESSION = '3b7d1b7e-5b6a-4c1e-9c2f-0a1b2c3d4e5f';

describe('createAPIServer sessions held by another process', () => {
  let clickhouse: StubClickHouse;
  let server: TestAPIServer | undefined;
  let configDir: string;
  let agentDir: string;

  async function startServer() {
    server = await createTestAPIServer({
      clickhouseUrl: clickhouse.url,
      logLevel: 'fatal',
      config: { agents: { claude_code: { cwd: agentDir } } },
      agentReadsFilename: new URL('./agent/testing/fake_agent_reads.ts', import.meta.url),
      claudeConfigDir: configDir,
    });
    return server.listen();
  }

  async function post(port: number, path: string, body?: unknown) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers:
        body === undefined
          ? { authorization: BASIC_AUTH }
          : { authorization: BASIC_AUTH, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'claude-config-'));
    agentDir = await mkdtemp(join(tmpdir(), 'agent-reads-'));
    // The Claude Code live-session registry that the server reads.
    await mkdir(join(configDir, 'sessions'));
    await writeFile(
      join(configDir, 'sessions', '1.json'),
      JSON.stringify({ pid: process.pid, sessionId: HELD_SESSION, kind: 'interactive' }),
    );
    clickhouse = await startStubClickHouse();
  });

  afterEach(async () => {
    await server?.dispose();
    server = undefined;
    await clickhouse.close();
    await rm(configDir, { recursive: true, force: true });
    await rm(agentDir, { recursive: true, force: true });
  });

  it('reports a held session as external and refuses prompts for it', async () => {
    const port = await startServer();
    const statuses = await fetch(`http://127.0.0.1:${port}/internal/agent/session_statuses`, {
      headers: { authorization: BASIC_AUTH },
    });
    expect(await statuses.json()).toEqual({ statuses: { [HELD_SESSION]: 'external' } });
    expect(
      await post(port, '/internal/agent/prompt', {
        provider: 'claude_code',
        session_id: HELD_SESSION,
        message_id: '1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a',
        new_session: false,
        text: 'hello',
      }),
    ).toMatchObject({ status: 409 });
  });
});
