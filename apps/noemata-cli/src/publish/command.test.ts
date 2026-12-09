import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import * as clack from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClickHouseResourceInstaller } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import { fileResourceLedger } from '@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts';
import {
  fakeClock,
  fakeResourceSQL,
} from '@noemata/clickhouse/shared/testing/fake_resource_sql.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type {
  ParsedArgs,
  RunCallback,
  RunConfig,
  RunOptionsConfig,
} from '@noemata/app-bootstrap/types.ts';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import type { DeploymentRevision } from '@noemata/cwd/deployment/revision';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { publicationResources } from '@noemata/clickhouse/shared/db/resources/publication_resources.ts';
import { coordinatorInstallLock } from '@noemata/clickhouse/shared/db/resources/resource_install_lock.ts';
import { CommandAbortedError } from '@noemata/commands/command_errors.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import type { CommandIO, CommandLogLevel } from '@noemata/commands/command_io.ts';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { AdoptionPolicy } from '../resource/confirm_adoption.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { ProjectDB, withProjectDB } from '../project/db/project_db.ts';
import {
  withProjectResources,
  withPublicationResources,
} from '../resource/with_project_resources.ts';
import { initializeDeployment } from '../project/deployment/initialize_deployment.ts';
import type { CLICommandHost } from '../commands/registered_commands.ts';
import type { CLIPublishOptions } from './cli_publish_spec.ts';
import { publishCheckout, runRestoreHead } from './command.ts';
import { restoreDeploymentHead } from './restore_head.ts';

const inputs = vi.hoisted(() => ({ argv: [] as string[] }));

vi.mock('@noemata/app-bootstrap/run.ts', () => ({
  run: async <O extends RunOptionsConfig>(callback: RunCallback<O>, config: RunConfig<O>) => {
    const parsed = parseArgs({
      args: inputs.argv,
      options: { debug: { type: 'boolean' }, trace: { type: 'boolean' }, ...config.options },
      allowNegative: config.allowNegative,
    });
    // parseArgs returns a broad union; these values were parsed with the callback's option schema.
    const args = {
      values: { debug: false, trace: false, silent: false, help: false, ...parsed.values },
      positionals: parsed.positionals,
    } as ParsedArgs<O>;
    const lifetime = new AbortController();
    try {
      await callback({
        args,
        logger: new ServerLoggerProvider({ format: 'json' }).get(),
        resourceAttributes: null,
        signal: lifetime.signal,
        development: null,
      });
    } finally {
      lifetime.abort();
    }
  },
}));
vi.mock('@clack/prompts', () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  confirm: vi.fn(),
  isCancel: () => false,
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), step: vi.fn(), success: vi.fn() },
}));
vi.mock('../project/resolve_project.ts', () => ({ resolveProject: vi.fn() }));
vi.mock('./restore_head.ts', () => ({ restoreDeploymentHead: vi.fn() }));

const revision: DeploymentRevision = {
  id: 'stored-revision',
  deployment_name: 'noemata',
  schema_version: SERVED_SCHEMA_VERSIONS.newest,
  noemata_version: '1.2.3',
  author: { name: 'jane', username: 'jane' },
  message: 'Published files',
  timestamp: '2026-01-10T12:00:00.000Z',
  parent: 'initial-revision',
  generation: 1,
};

beforeEach(() => {
  vi.clearAllMocks();
  inputs.argv = ['--restore-head', revision.id];
  vi.mocked(resolveProject).mockResolvedValue({
    name: 'project',
    dir: '/project',
    config: {
      fs: { local: {} },
      db: { clickhouse: { external: { hosts: 'http://localhost:8123' } } },
    },
    local: {},
    worktreeName: null,
  });
  vi.mocked(restoreDeploymentHead).mockResolvedValue(revision);
});

describe('publication recovery', () => {
  it.each([false, true])('routes head recovery with dryRun=%s', async (dryRun) => {
    if (dryRun) {
      inputs.argv.push('--dry-run');
    }
    await runRestoreHead();
    expect(restoreDeploymentHead).toHaveBeenCalledWith(
      expect.objectContaining({
        revisionID: revision.id,
        dryRun,
      }),
    );
    expect(clack.outro).toHaveBeenCalledWith(expect.stringContaining(revision.id));
  });

  it('rejects recovery combined with --force', async () => {
    inputs.argv.push('--force');
    await expect(runRestoreHead()).rejects.toBeInstanceOf(GracefulExitError);
    expect(restoreDeploymentHead).not.toHaveBeenCalled();
  });

  it('rejects a publication message during recovery', async () => {
    inputs.argv.push('--message', 'Draft changes');
    await expect(runRestoreHead()).rejects.toBeInstanceOf(GracefulExitError);
    expect(restoreDeploymentHead).not.toHaveBeenCalled();
  });
});

vi.mock('../project/db/project_db.ts', async (importOriginal) => {
  const actual = await importOriginal<{ withProjectDB: typeof withProjectDB }>();
  return { ...actual, withProjectDB: vi.fn(actual.withProjectDB) };
});
vi.mock('../resource/with_project_resources.ts', async (importOriginal) => {
  const actual = await importOriginal<{
    withProjectResources: typeof withProjectResources;
    withPublicationResources: typeof withPublicationResources;
  }>();
  return {
    ...actual,
    withProjectResources: vi.fn(actual.withProjectResources),
    withPublicationResources: vi.fn(actual.withPublicationResources),
  };
});

describe('draft publication', () => {
  let dir: string;
  let lifetime: AbortController;
  let project: Project;
  /** The messages the command logged, as `<level> <message>`. */
  let logged: string[];

  beforeEach(async () => {
    lifetime = new AbortController();
    logged = [];
    dir = await mkdtemp(join(tmpdir(), 'noemata-publish-cli-'));
    vi.stubEnv('NOEMATA_USERNAME', 'jane');
    vi.stubEnv('NOEMATA_PASSWORD', '');
    project = {
      name: 'test',
      dir,
      config: { db: { clickhouse: { binary: {} } }, fs: { local: {} } },
      local: {},
      worktreeName: null,
    };
    vi.spyOn(ProjectDB.prototype, 'access').mockResolvedValue({
      user: { username: 'jane', password: '' },
    });
    vi.spyOn(ProjectDB.prototype, 'openEngine').mockResolvedValue(createMockDBEngine());
    // Installs into a fake database. The publication helper wires the fake
    // installer under the deployment's real installation lock.
    vi.mocked(withProjectResources).mockImplementation(async ({ areaLayers, signal }, fn) =>
      fn(
        new ClickHouseResourceInstaller({
          sql: fakeResourceSQL([]),
          ledger: fileResourceLedger({ layers: areaLayers, database: 'default', signal }),
          deployment: 'noemata',
          database: 'default',
          logger: SILENT_LOGGER,
          clock: fakeClock(Date.UTC(2026, 0, 10, 12)),
          onProgress: () => {},
        }),
      ),
    );
    vi.mocked(withPublicationResources).mockImplementation(async (options, fn) => {
      const { deployment, db, signal } = options;
      return withProjectResources(
        { db, areaLayers: deployment.areaLayers, onProgress: options.onProgress, signal },
        (installer) =>
          fn((adoption) =>
            publicationResources({
              installer,
              lock: coordinatorInstallLock({
                coordinator: deployment.coordinator,
                deployment: installer.deployment,
                holder: 'test',
              }),
              onPlan: options.onPlan,
              credentials: options.credentials,
              adoption,
            }),
          ),
      );
    });
    await mkdir(join(dir, '@frames'), { recursive: true });
    await initializeDeployment({
      project,
      logger: SILENT_LOGGER,
      signal: lifetime.signal,
      version: '1.2.3',
      adoption: new AdoptionPolicy(false, null),
    });
    await writeFile(
      join(dir, '@frames', 'clean.frame.json'),
      JSON.stringify({ view: { tables: {} } }),
    );
    vi.clearAllMocks();
  });

  afterEach(async () => {
    lifetime.abort();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  /** A non-interactive `io` that records each log message in {@link logged}. */
  function recording(): CommandIO {
    return createNonInteractiveCommandIO(
      {
        ...SILENT_COMMAND_OUTPUT,
        log: (level: CommandLogLevel, message: string) => logged.push(`${level} ${message}`),
      },
      lifetime.signal,
    );
  }

  /** An interactive `io` that answers confirmations with `answers`, in order. */
  function answering(answers: boolean[]): CommandIO {
    return { ...recording(), mode: 'interactive', confirm: async () => answers.shift()! };
  }

  function publish(args: CLIPublishOptions = {}, io: CommandIO = recording()) {
    const host: CLICommandHost = {
      location: { cwd: dir, projectDir: dir },
      resources: new AsyncDisposableStack(),
      workspace: () => Promise.reject(new Error('Publication does not open the workspace.')),
      frameStore: () => Promise.reject(new Error('Publication does not open the frame store.')),
      project: async () => project,
      logger: SILENT_LOGGER,
    };
    return publishCheckout(project, { args, io, signal: lifetime.signal, host, emit: () => {} });
  }

  it('plans and publishes in one database context without opening a query engine', async () => {
    const result = await publish();
    expect(result.outcome).toBe('published');
    expect(withProjectDB).toHaveBeenCalledOnce();
    expect(ProjectDB.prototype.openEngine).not.toHaveBeenCalled();
    expect(clack.log.error).not.toHaveBeenCalled();
  });

  it.each([false, true])('shows file paths only with --verbose (%s)', async (verbose) => {
    await writeFile(join(dir, '@frames', 'review.md'), 'Review this change');
    const result = await publish({ dry_run: true, verbose });
    expect({
      outcome: result.outcome,
      paths: logged.filter((message) => message.includes('review.md')),
    }).toEqual({ outcome: 'planned', paths: verbose ? ['step add    @frames/review.md'] : [] });
  });

  it.each([{ dry_run: false }, { dry_run: true }])(
    'reports invalid frames and publishes nothing with %o',
    async (args) => {
      await writeFile(join(dir, '@frames', 'broken.frame.json'), '{ not json');
      const result = await publish(args);
      expect(result.outcome).toBe('invalid');
      expect(clack.log.error).toHaveBeenCalledWith(
        expect.stringContaining('nothing was published'),
      );
    },
  );

  it('plans a dry run with the settings of the project config and leaves the settings file unchanged', async () => {
    await publish();
    const settingsPath = join(dir, '.settings.json');
    const published = await readFile(settingsPath, 'utf-8');
    project = {
      ...project,
      config: { ...project.config, collect: { schema: { noemata: { default_retention: '3d' } } } },
    };
    logged = [];
    await publish({ dry_run: true, verbose: true });
    expect({
      steps: logged.filter((message) => message.includes('.settings.json')),
      disk: await readFile(settingsPath, 'utf-8'),
    }).toEqual({ steps: ['step update .settings.json'], disk: published });
  });

  it('skips validation in a dry run with --force', async () => {
    await writeFile(join(dir, '@frames', 'broken.frame.json'), '{ not json');
    const result = await publish({ dry_run: true, force: true });
    expect(result.outcome).toBe('planned');
    expect(clack.log.error).not.toHaveBeenCalled();
  });

  describe('over a head below the oldest served schema version', () => {
    const own = { ...SERVED_SCHEMA_VERSIONS };
    afterEach(() => {
      Object.assign(SERVED_SCHEMA_VERSIONS, own);
    });

    it('refuses without --bump-required-version, and with it replaces the head without file changes', async () => {
      // The head records `own.newest` and the working directory matches it.
      await publish();
      Object.assign(SERVED_SCHEMA_VERSIONS, { newest: own.newest + 1, oldest: own.newest + 1 });

      await expect(publish()).rejects.toThrow(CommandAbortedError);
      const result = await publish({ bump_required_version: true });

      expect({ outcome: result.outcome, changes: result.changes }).toEqual({
        outcome: 'published',
        changes: [],
      });
    });
  });

  describe('a table without an owner', () => {
    const TABLE = 'default.otel_logs';

    beforeEach(() => {
      // Each plan adopts `TABLE`: a managed table entry declares it, and the
      // existing table has no owner comment.
      const planned = ClickHouseResourceInstaller.prototype.plan;
      vi.spyOn(ClickHouseResourceInstaller.prototype, 'plan').mockImplementation(async function (
        this: ClickHouseResourceInstaller,
        ...args
      ) {
        const resources = await planned.apply(this, args);
        return {
          ...resources,
          adoptions: [{ table: TABLE, resource: 'otel_logs', replacedComment: null }],
        };
      });
      vi.spyOn(ClickHouseResourceInstaller.prototype, 'assertInstallable');
    });
    /** The approval of each plan and publication pass. */
    const approvals = () =>
      vi
        .mocked(ClickHouseResourceInstaller.prototype.assertInstallable)
        .mock.calls.map(([, approval]) => approval);

    it('is refused without a terminal and without --adopt-tables, in a dry run too', async () => {
      for (const args of [{}, { dry_run: true }]) {
        await expect(publish(args)).rejects.toThrow(
          expect.objectContaining({
            name: CommandAbortedError.name,
            message: expect.stringContaining('Pass --adopt-tables to approve.'),
          }),
        );
      }
      expect(approvals()).toEqual([{ all: {} }, { all: {} }]);
    });

    it('is adopted with --adopt-tables after one plan', async () => {
      const result = await publish({ adopt_tables: true });
      expect({ outcome: result.outcome, approvals: approvals() }).toEqual({
        outcome: 'published',
        approvals: [{ all: {} }, { all: {} }],
      });
    });

    it('is adopted in a terminal after confirmation', async () => {
      const result = await publish({}, answering([true]));
      expect({ outcome: result.outcome, approvals: approvals() }).toEqual({
        outcome: 'published',
        approvals: [{ all: {} }, { all: {} }],
      });
    });

    it('publishes nothing when the user declines', async () => {
      await expect(publish({}, answering([false]))).rejects.toThrow(CommandFailedError);
      expect(approvals()).toEqual([{ all: {} }]);
    });
  });

  it('rejects malformed resource declarations even with --force', async () => {
    await writeFile(join(dir, '@frames', 'clean.resources.json'), '{ not json');
    await expect(publish({ force: true })).rejects.toThrow(CommandFailedError);
    expect(ProjectDB.prototype.openEngine).not.toHaveBeenCalled();
  });
});
