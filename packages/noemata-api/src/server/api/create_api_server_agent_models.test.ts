import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentModelOption, AgentModels } from '@noemata/specs/model/agent/model_option.ts';
import { startStubClickHouse, type StubClickHouse } from '../testing/stub_clickhouse.ts';
import { BASIC_AUTH, createTestAPIServer, type TestAPIServer } from '../testing/test_api_server.ts';

const INSTALLED: AgentModels = {
  models: [{ name: 'sonnet', label: 'Sonnet', effort_levels: ['low', 'high'] }],
  default_model: { label: 'Sonnet', effort_levels: ['low', 'high'] },
};

describe('createAPIServer agent models', () => {
  let clickhouse: StubClickHouse;
  let server: TestAPIServer | undefined;
  /** The agent's directory, which holds the reads that the fake read process returns. */
  let agentDir: string;

  async function getModels(claudeCode: { models?: AgentModelOption[] }) {
    server = await createTestAPIServer({
      clickhouseUrl: clickhouse.url,
      logLevel: 'fatal',
      config: { agents: { claude_code: { ...claudeCode, cwd: agentDir } } },
      agentReadsFilename: new URL('./agent/testing/fake_agent_reads.ts', import.meta.url),
    });
    const port = await server.listen();
    const response = await fetch(
      `http://127.0.0.1:${port}/internal/agent/models?provider=claude_code`,
      {
        headers: { authorization: BASIC_AUTH },
      },
    );
    const reads = await readFile(join(agentDir, 'reads.log'), 'utf8').catch(() => '');
    return { status: response.status, body: await response.json(), reads };
  }

  beforeEach(async () => {
    agentDir = await mkdtemp(join(tmpdir(), 'agent-reads-'));
    await writeFile(join(agentDir, 'reads.json'), JSON.stringify({ list_models: INSTALLED }));
    clickhouse = await startStubClickHouse();
  });

  afterEach(async () => {
    await server?.dispose();
    server = undefined;
    await clickhouse.close();
    await rm(agentDir, { recursive: true, force: true });
  });

  it('reports the models and the default model of the installation when the config sets no models', async () => {
    expect(await getModels({})).toEqual({
      status: 200,
      body: INSTALLED,
      reads: 'list_models\n',
    });
  });

  it('reports the configured models without starting a read process', async () => {
    const models = [{ name: 'claude-opus-5-5', label: 'Opus 5.5' }];
    expect(await getModels({ models })).toEqual({ status: 200, body: { models }, reads: '' });
  });
  it('orders configured efforts by the provider', async () => {
    expect(
      await getModels({
        models: [{ name: 'opus', label: 'Opus', effort_levels: ['max', 'low', 'high'] }],
      }),
    ).toEqual({
      status: 200,
      reads: '',
      body: { models: [{ name: 'opus', label: 'Opus', effort_levels: ['low', 'high', 'max'] }] },
    });
  });

  it('rejects configured effort levels from another provider', async () => {
    expect(
      (await getModels({ models: [{ name: 'opus', label: 'Opus', effort_levels: ['ultra'] }] }))
        .status,
    ).toBe(400);
  });

  it('selects the requested provider catalog and rejects unknown providers', async () => {
    server = await createTestAPIServer({
      clickhouseUrl: clickhouse.url,
      logLevel: 'fatal',
      config: {
        agents: {
          claude_code: { models: [{ name: 'sonnet', label: 'Sonnet' }] },
          codex: { models: [{ name: 'large', label: 'Large' }] },
        },
      },
    });
    const port = await server.listen();
    const responses = await Promise.all(
      ['claude_code', 'codex', 'unknown'].map(async (provider) => {
        const response = await fetch(
          `http://127.0.0.1:${port}/internal/agent/models?provider=${provider}`,
          { headers: { authorization: BASIC_AUTH } },
        );
        return { status: response.status, body: await response.json() };
      }),
    );
    expect(responses).toMatchObject([
      { status: 200, body: { models: [{ name: 'sonnet' }] } },
      { status: 200, body: { models: [{ name: 'large' }] } },
      { status: 400 },
    ]);
  });

  it('exposes provider identity and common model settings in the auth context', async () => {
    server = await createTestAPIServer({
      clickhouseUrl: clickhouse.url,
      config: {
        agents: {
          claude_code: {
            default_model: 'sonnet',
            default_effort: 'high',
            cwd: agentDir,
            open_in_desktop: true,
          },
          codex: { default_model: 'large', default_effort: 'high', cwd: agentDir },
        },
      },
    });
    const port = await server.listen();
    const response = await fetch(`http://127.0.0.1:${port}/internal/auth/context`, {
      headers: { authorization: BASIC_AUTH },
    });
    expect({ status: response.status, body: await response.json() }).toMatchObject({
      status: 200,
      body: {
        agent: {
          providers: [
            {
              provider: 'claude_code',
              default_model: 'sonnet',
              default_effort: 'high',
              capabilities: ['open_in_desktop'],
            },
            { provider: 'codex', default_model: 'large', default_effort: 'high', capabilities: [] },
          ],
        },
      },
    });
  });
});
