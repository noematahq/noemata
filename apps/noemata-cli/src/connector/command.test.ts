import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest';
import { log } from '@clack/prompts';
import { run } from '@noemata/app-bootstrap/run.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { createHTTPTransport } from '@noemata/deployment/http/create_http_transport.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { withProjectDBEngine } from '../project/db/with_project_db_engine.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { writeNoemataConfig } from '../services/noemata/write_config.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { withSecretStore } from '../secret/with_secret_store.ts';
import { runConnectorCommand } from './command.ts';

vi.mock('@noemata/app-bootstrap/run.ts', () => ({ run: vi.fn() }));
vi.mock('../project/resolve_project.ts', () => ({ resolveProject: vi.fn() }));
vi.mock('../project/db/with_project_db_engine.ts', () => ({ withProjectDBEngine: vi.fn() }));
vi.mock('@noemata/deployment/http/create_http_transport.ts', () => ({
  createHTTPTransport: vi.fn(),
}));
vi.mock('@clack/prompts', () => ({
  log: { info: vi.fn(), success: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

let dir: string;
beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(join(tmpdir(), 'connector-command-'));
  const project: Project = {
    dir,
    name: 'test',
    config: { db: { clickhouse: { binary: {} } }, fs: { local: {} } },
    local: {},
    worktreeName: null,
  };
  await writeNoemataConfig(getProjectPaths(project), project.config, null);
  vi.mocked(resolveProject).mockResolvedValue(project);
  (withProjectDBEngine as Mock).mockImplementation(async (_options, fn) =>
    fn(createMockDBEngine()),
  );
  await mkdir(join(dir, '@frames/@noemata'), { recursive: true });
  await writeFile(
    join(dir, '@frames/@noemata/providers.templates.json'),
    await readFile(
      new URL(
        '../../../../packages/integrations/noemata/frames/providers.templates.json',
        import.meta.url,
      ),
    ),
  );
  await writeFile(
    join(dir, '@frames/team.connectors.json'),
    JSON.stringify({
      connectors: {
        github: {
          enabled: true,
          use: {
            ref: '@frames/@noemata/providers.templates.json#github_create_issue',
            params: {
              credential: { '@expr/secret': './token.secret.json' },
              owner: 'owner',
              repo: 'repo',
            },
          },
        },
      },
    }),
  );
  await writeFile(
    join(dir, '@frames/token.secret.json'),
    JSON.stringify({ source: { managed: { revision: 'r1' } } }),
  );
  await writeFile(join(dir, 'input.json'), JSON.stringify({ issue: { title: 'Test issue' } }));
  const controller = new AbortController();
  try {
    await withProjectDB({ project, logger: SILENT_LOGGER }, (db) =>
      withSecretStore(db, '@frames/token.secret.json', controller.signal, (store) =>
        store.create(
          { path: '@frames/token.secret.json', revision: 'r1' },
          'private-token',
          controller.signal,
        ),
      ),
    );
  } finally {
    controller.abort();
  }
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
async function command(dryRun: boolean) {
  (run as Mock).mockImplementation(async (fn) =>
    fn({
      args: {
        positionals: ['test', '@frames/team.connectors.json#github'],
        values: { input: join(dir, 'input.json'), 'dry-run': dryRun },
      },
      logger: SILENT_LOGGER,
    }),
  );
  return runConnectorCommand();
}
it('resolves an encrypted local-store credential only when sending and hides response data', async () => {
  const send = vi.fn(async (request) => {
    expect(request.headers.get('authorization')).toBe('Bearer private-token');
    return new Response('private-response', { status: 201 });
  });
  vi.mocked(createHTTPTransport).mockReturnValue(send);
  await command(false);
  expect(send).toHaveBeenCalledOnce();
  const output = JSON.stringify(
    [log.info, log.success, log.error].flatMap((fn) => vi.mocked(fn).mock.calls),
  );
  expect(output).toContain('Connector completed.');
  expect(output).not.toContain('private-token');
  expect(output).not.toContain('private-response');
});
it('captures a dry run without opening a transport or printing the credential', async () => {
  await command(true);
  expect(createHTTPTransport).not.toHaveBeenCalled();
  expect(log.success).toHaveBeenCalledWith('Dry run stopped at the first HTTP request.');
  expect(
    JSON.stringify([log.info, log.success, log.warn].flatMap((fn) => vi.mocked(fn).mock.calls)),
  ).not.toContain('private-token');
});
it.each([
  ['a real run', false],
  ['a dry run', true],
])('stops %s on a missing credential before any request', async (_, dryRun) => {
  await rm(join(dir, '.data'), { recursive: true, force: true });
  // Recreate only host configuration, leaving credential storage absent.
  const project = await resolveProject({ cwd: dir, interactive: false });
  await writeNoemataConfig(getProjectPaths(project), project.config, null);
  const send = vi.fn(async () => new Response('{}', { status: 201 }));
  vi.mocked(createHTTPTransport).mockReturnValue(send);
  await expect(command(dryRun)).rejects.toMatchObject({ exitCode: 1 });
  expect(send).not.toHaveBeenCalled();
  expect(log.warn).toHaveBeenCalledWith(
    expect.stringMatching(/token\.secret\.json .*: missing\.$/),
  );
  expect(log.error).toHaveBeenCalledWith(
    'Cannot test the connector. @frames/token.secret.json: revision "r1" is missing; import a credential with noemata secret set.',
  );
  expect(log.success).not.toHaveBeenCalled();
});
