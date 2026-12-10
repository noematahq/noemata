import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { ClickHouseResourceInstaller } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import { TableAdoptionRequiredError } from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import { ledgerRollups } from '@noemata/clickhouse/shared/db/resources/resource_ledger.ts';
import { fileResourceLedger } from '@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts';
import {
  fakeClock,
  fakeResourceSQL,
  serverTimeAnswer,
  tableColumnsAnswer,
  type FakeResourceSQL,
} from '@noemata/clickhouse/shared/testing/fake_resource_sql.ts';
import { DeploymentHeadExistsError, StaleDeploymentError } from '@noemata/cwd/deployment/errors';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { textContents, withHash } from '@noemata/cwd/file_system';
import { TrackedPaths } from '@noemata/cwd/host/tracked_paths';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { PublicationCheckReport } from '@noemata/deployment/publication/validate_publication.ts';
import { UPGRADE_SCRIPTS } from '../../upgrade/migration_registry.ts';
import { withProjectResources } from '../../resource/with_project_resources.ts';
import { ProjectDB } from '../db/project_db.ts';
import { restoreDeploymentHead } from '../../publish/restore_head.ts';
import { frameJSON } from '../../testing/frame_json.ts';
import { AdoptionPolicy } from '../../resource/confirm_adoption.ts';
import {
  initializeDeployment,
  planInitialization,
  prepareDeployment,
} from './initialize_deployment.ts';
import { withProjectDeployment } from './with_project_deployment.ts';

const NOW = Date.UTC(2026, 0, 10, 12);

/**
 * Settings recorded in generation 0 when the project leaves
 * `db.clickhouse.cluster` unset and omits the `collect` section.
 */
const SETTINGS = {
  '.settings.json': `${JSON.stringify(
    {
      db: { clickhouse: { cluster: 'default' } },
      collect: { schema: { owner: 'noemata' } },
      integrations: {},
    },
    null,
    2,
  )}\n`,
};

vi.mock('../../resource/with_project_resources.ts', async (importOriginal) => {
  const actual = await importOriginal<{ withProjectResources: typeof withProjectResources }>();
  return { ...actual, withProjectResources: vi.fn(actual.withProjectResources) };
});
vi.mock('../../resource/report_resources.ts', () => ({
  resourceReport: () => ({ plan: () => {}, prune: () => {}, progress: () => {}, finish: () => {} }),
}));

let dir: string;
let project: Project;
let sql: FakeResourceSQL;
let clock: ReturnType<typeof fakeClock>;
let lifetime: AbortController;
let signal: AbortSignal;

beforeEach(async () => {
  lifetime = new AbortController();
  signal = lifetime.signal;
  // The current user, whom a revision on disk is recorded under.
  vi.stubEnv('NOEMATA_USERNAME', 'jane');
  vi.stubEnv('NOEMATA_PASSWORD', '');
  dir = await mkdtemp(join(tmpdir(), 'noemata-init-'));
  project = {
    name: 'test',
    dir,
    config: {
      fs: { local: {} },
      db: { clickhouse: { external: { hosts: 'http://localhost:8123' } } },
    },
    local: {},
    worktreeName: null,
  };
  clock = fakeClock(NOW);
  sql = fakeResourceSQL([
    { includes: "concat(database, '.', name) IN", rows: () => [] },
    { includes: 'FROM system.tables WHERE', rows: () => [{ exists: false }] },
    { includes: 'CHECK GRANT', rows: () => [{ result: 1 }] },
    { includes: 'AS from_ms', rows: () => [{ from_ms: String(Date.UTC(2026, 0, 10)) }] },
    tableColumnsAnswer(['Timestamp', 'ServiceName']),
    serverTimeAnswer(() => clock.current()),
  ]);
  vi.mocked(withProjectResources).mockImplementation(async ({ areaLayers, signal }, fn) =>
    fn(
      new ClickHouseResourceInstaller({
        sql,
        ledger: fileResourceLedger({ layers: areaLayers, database: 'default', signal }),
        deployment: 'noemata',
        database: 'default',
        logger: SILENT_LOGGER,
        clock,
        onProgress: () => {},
      }),
    ),
  );
  await mkdir(join(dir, '@frames'), { recursive: true });
  await writeFile(join(dir, '@frames', 'a.frame.json'), frameJSON('a1'));
  await mkdir(join(dir, '@frames', '.local'), { recursive: true });
  await writeFile(join(dir, '@frames', '.local', 'b.frame.json'), frameJSON('b1'));
});

afterEach(async () => {
  lifetime.abort();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

/** Initializes the project's deployment as `noemata init` version 1.2.3 does. */
const init = (onChecked?: (report: PublicationCheckReport) => Promise<void>) =>
  initializeDeployment({
    project,
    logger: SILENT_LOGGER,
    signal,
    version: '1.2.3',
    onChecked,
    adoption: new AdoptionPolicy(false, null),
  });

/** The served revision's paths and contents, read as the server would. */
async function served(): Promise<Record<string, string>> {
  return withProjectDeployment(
    { db: new ProjectDB(project, SILENT_LOGGER), reads: 'serving', signal },
    async ({ history }) => {
      const snapshot = await history.snapshot(signal);
      const files = await history.read([...snapshot.content.entries.values()], signal);
      return Object.fromEntries(
        files
          .map((result) => ('file' in result ? result.file : null))
          .filter((file) => file !== null)
          .map((file) => [file.path, textContents(file.contents)])
          .sort(([a], [b]) => a.localeCompare(b)),
      );
    },
  );
}

async function writeRollup(): Promise<string> {
  const frameDir = join(dir, '@frames', 'views', 'traces');
  const resources = join(frameDir, 'spans.resources.json');
  await mkdir(frameDir, { recursive: true });
  await writeFile(
    join(frameDir, 'index.frame.json'),
    JSON.stringify({
      view: {
        tables: {
          spans: {
            table: {
              from: 'otel_traces',
              timestamp: 'Timestamp',
              with: { Requests: 'count()' },
            },
          },
        },
      },
    }),
  );
  await writeFile(
    resources,
    JSON.stringify({
      resources: {
        by_service: {
          enabled: true,
          rollup: {
            from: 'spans',
            dimensions: ['ServiceName'],
            measures: ['Requests'],
            variants: { '1m': { grain: '1m' } },
          },
        },
      },
    }),
  );
  return resources;
}

describe('initializeDeployment on disk', () => {
  it.each(['activation', 'backfill'] as const)(
    'retires an initial installation interrupted during %s after its last resources file is removed',
    async (phase) => {
      const resources = await writeRollup();
      const command = sql.command;
      sql.command = async (statement, signal) => {
        const trigger = phase === 'activation' ? 'CREATE OR REPLACE VIEW' : 'INSERT INTO';
        if (statement.startsWith(trigger)) {
          throw new Error(`Injected ${phase} failure`);
        }
        await command(statement, signal);
      };
      const options = {
        project,
        logger: SILENT_LOGGER,
        signal,
        version: '1.2.3',
        adoption: new AdoptionPolicy(false, null),
      };
      await expect(initializeDeployment(options)).rejects.toThrow(`Injected ${phase} failure`);
      const state = () =>
        withProjectDeployment(
          { db: new ProjectDB(project, SILENT_LOGGER), reads: 'serving', signal },
          async ({ history, areaLayers }) => {
            const ledger = fileResourceLedger({ layers: areaLayers, database: 'default', signal });
            return {
              head: await history.headID(signal),
              rollups: ledgerRollups((await ledger.read(['otel_traces'], signal))[0]!).map(
                ({ state, retiredAtMs, retainUntilMs }) => ({ state, retiredAtMs, retainUntilMs }),
              ),
            };
          },
        );
      expect(await state()).toEqual({
        head: null,
        rollups: [
          {
            state: phase === 'activation' ? 'ready' : 'backfilling',
            retiredAtMs: null,
            retainUntilMs: null,
          },
        ],
      });
      expect(Object.fromEntries((await new TrackedPaths(dir).read()).paths)).toEqual({});
      await unlink(resources);
      const result = await initializeDeployment(options);
      expect(result).toHaveProperty('initialized');
      expect(await state()).toEqual({
        head: 'initialized' in result ? result.initialized.revision.id : null,
        rollups: [
          {
            state: 'retired',
            retiredAtMs: clock.current(),
            retainUntilMs: clock.current() + 7 * 24 * 60 * 60 * 1000,
          },
        ],
      });
    },
  );

  it.each(['activation', 'backfill'] as const)(
    'repairs stored resource installation during recovery after %s fails',
    async (phase) => {
      await writeRollup();
      const command = sql.command;
      sql.command = async (statement, signal) => {
        const trigger = phase === 'activation' ? 'CREATE OR REPLACE VIEW' : 'INSERT INTO';
        if (statement.startsWith(trigger)) {
          throw new Error(`Injected ${phase} failure`);
        }
        await command(statement, signal);
      };
      await expect(
        initializeDeployment({
          project,
          logger: SILENT_LOGGER,
          signal,
          version: '1.2.3',
          adoption: new AdoptionPolicy(false, null),
        }),
      ).rejects.toThrow(`Injected ${phase} failure`);
      const revisionID = await withProjectDeployment(
        { db: new ProjectDB(project, SILENT_LOGGER), reads: 'serving', signal },
        async ({ history }) => (await history.storedRevisions(signal))[0]!.id,
      );
      const restore = () =>
        restoreDeploymentHead({
          project,
          logger: SILENT_LOGGER,
          signal,
          revisionID,
          dryRun: false,
          verbose: false,
        });
      await expect(restore()).rejects.toThrow(`Injected ${phase} failure`);
      expect(await served()).toEqual({});
      sql.command = command;
      expect(await restore()).toMatchObject({ id: revisionID, generation: 0 });
      expect(await restore()).toMatchObject({ id: revisionID });
      expect(await served()).toHaveProperty('@frames/views/traces/spans.resources.json');
    },
  );

  it('publishes generation 0 from the publishable files on disk, leaving local files out', async () => {
    const outcome = await initializeDeployment({
      project,
      logger: SILENT_LOGGER,
      signal,
      version: '1.2.3',
      adoption: new AdoptionPolicy(false, null),
    });
    expect(outcome).toMatchObject({
      initialized: {
        files: 2,
        revision: {
          generation: 0,
          parent: null,
          schema_version: SERVED_SCHEMA_VERSIONS.newest,
          // Initialization wrote and validated the files, so this build's migrations are already applied.
          migrations: UPGRADE_SCRIPTS.map(({ id }) => id),
          noemata_version: '1.2.3',
          message: 'Initial revision',
        },
      },
    });
    expect(await served()).toEqual({ ...SETTINGS, '@frames/a.frame.json': frameJSON('a1') });
    // The adopted files are tracked, so deleting one on disk publishes as a deletion.
    expect(Object.fromEntries((await new TrackedPaths(dir).read()).paths)).toEqual({
      '.settings.json': withHash({ path: '', contents: { string: SETTINGS['.settings.json'] } })
        .hash,
      '@frames/a.frame.json': withHash({ path: '', contents: { string: frameJSON('a1') } }).hash,
    });
  });

  it('refuses an invalid generation 0 and publishes nothing', async () => {
    await writeFile(join(dir, '@frames', 'broken.frame.json'), '{ not json');
    const onChecked = vi.fn();
    const outcome = await init(onChecked);
    expect(outcome).toEqual({ invalid: {} });
    expect(onChecked).toHaveBeenCalledExactlyOnceWith({
      ok: false,
      issues: [expect.objectContaining({ path: '@frames/broken.frame.json', severity: 'error' })],
    });
    const head = await withProjectDeployment(
      { db: new ProjectDB(project, SILENT_LOGGER), reads: 'serving', signal },
      (deployment) => deployment.history.headID(signal),
    );
    expect(head).toBeNull();
  });

  it('excludes local files from generation 0 validation', async () => {
    await writeFile(join(dir, '@frames', '.local', 'b.frame.json'), '{ not json');
    const onChecked = vi.fn();
    const outcome = await init(onChecked);
    expect(outcome).toMatchObject({ initialized: { files: 2 } });
    expect(onChecked).toHaveBeenCalledExactlyOnceWith({ ok: true, issues: [] });
  });

  it('refuses a generation 0 planned before another initialization published', async () => {
    await withProjectDeployment(
      { db: new ProjectDB(project, SILENT_LOGGER), reads: 'serving', signal },
      async (deployment) => {
        // The slower initialization listed the files first...
        const planned = await planInitialization({ project, deployment, version: '1.2.3', signal });
        if (!('plan' in planned)) {
          throw new Error('expected a plan');
        }
        expect(planned.plan.expected).toBeNull();
        // ...and the faster one published a newer file meanwhile.
        await writeFile(join(dir, '@frames', 'a.frame.json'), frameJSON('a2'));
        await initializeDeployment({
          project,
          logger: SILENT_LOGGER,
          signal,
          version: '1.2.3',
          adoption: new AdoptionPolicy(false, null),
        });
        await expect(deployment.history.publish(planned.plan, signal)).rejects.toSatisfy(
          StaleDeploymentError.is,
        );
      },
    );
    expect(await served()).toEqual({ ...SETTINGS, '@frames/a.frame.json': frameJSON('a2') });
  });

  it('reports the current revision when the deployment is initialized already', async () => {
    const first = await initializeDeployment({
      project,
      logger: SILENT_LOGGER,
      signal,
      version: '1.2.3',
      adoption: new AdoptionPolicy(false, null),
    });
    await writeFile(join(dir, '@frames', 'c.frame.json'), frameJSON('c1'));
    const again = await initializeDeployment({
      project,
      logger: SILENT_LOGGER,
      signal,
      version: '1.2.4',
      adoption: new AdoptionPolicy(false, null),
    });
    expect('current' in again ? again.current.revision : null).toEqual(
      'initialized' in first ? first.initialized.revision : null,
    );
    expect(await served()).toEqual({ ...SETTINGS, '@frames/a.frame.json': frameJSON('a1') });
  });
});

describe('initializeDeployment with a table to adopt', () => {
  const TABLE = 'default.otel_logs';
  let approve: MockInstance<ClickHouseResourceInstaller['assertInstallable']>;
  let plan: MockInstance<ClickHouseResourceInstaller['plan']>;

  beforeEach(() => {
    // Each plan adopts `TABLE`: a managed table entry declares it, and the
    // existing table has no owner comment.
    const planned = ClickHouseResourceInstaller.prototype.plan;
    plan = vi
      .spyOn(ClickHouseResourceInstaller.prototype, 'plan')
      .mockImplementation(async function (this: ClickHouseResourceInstaller, ...args) {
        const resources = await planned.apply(this, args);
        return {
          ...resources,
          adoptions: [{ table: TABLE, resource: 'otel_logs', replacedComment: null }],
        };
      });
    approve = vi.spyOn(ClickHouseResourceInstaller.prototype, 'assertInstallable');
  });
  afterEach(() => {
    plan.mockRestore();
    approve.mockRestore();
  });

  /** The approval of each planning pass, as `all` or the sorted approved tables. */
  const approvals = () =>
    approve.mock.calls.map(([, approval]) =>
      'all' in approval ? 'all' : [...approval.tables].sort(),
    );
  const head = () =>
    withProjectDeployment(
      { db: new ProjectDB(project, SILENT_LOGGER), reads: 'serving', signal },
      (deployment) => deployment.history.headID(signal),
    );
  const initWith = (adoption: AdoptionPolicy) =>
    initializeDeployment({ project, logger: SILENT_LOGGER, signal, version: '1.2.3', adoption });

  it('asks once and publishes generation 0 with the approved table', async () => {
    const confirm = vi.fn(async (_refusal: TableAdoptionRequiredError) => true);
    const outcome = await initWith(new AdoptionPolicy(false, confirm));
    expect({
      initialized: 'initialized' in outcome,
      approvals: approvals(),
      asked: confirm.mock.calls.map(([refusal]) => [refusal.deployment, refusal.tables]),
    }).toEqual({
      initialized: true,
      approvals: [[], [TABLE]],
      asked: [['noemata', [TABLE]]],
    });
  });

  it('publishes nothing when the adoption is declined or no prompt may run', async () => {
    for (const confirm of [async () => false, null]) {
      await expect(initWith(new AdoptionPolicy(false, confirm))).rejects.toSatisfy(
        TableAdoptionRequiredError.is,
      );
    }
    expect(await head()).toBeNull();
  });

  it('refuses to restore a head whose plan adopts a table, in a dry run too', async () => {
    const outcome = await initWith(new AdoptionPolicy(true, null));
    const revisionID = 'initialized' in outcome ? outcome.initialized.revision.id : '';
    approve.mockClear();
    for (const dryRun of [true, false]) {
      await expect(
        restoreDeploymentHead({
          project,
          logger: SILENT_LOGGER,
          revisionID,
          dryRun,
          verbose: false,
          signal,
        }),
      ).rejects.toSatisfy(TableAdoptionRequiredError.is);
    }
    expect(approvals()).toEqual([[], []]);
  });

  it('adopts without asking with --adopt-tables', async () => {
    const outcome = await initWith(new AdoptionPolicy(true, null));
    expect({ initialized: 'initialized' in outcome, approvals: approvals() }).toEqual({
      initialized: true,
      approvals: ['all'],
    });
  });
});

describe('initializeDeployment after the head was lost', () => {
  /** Publishes generation 1 with one more file, as `noemata publish` would. */
  async function publishGeneration1(): Promise<string> {
    return withProjectDeployment(
      { db: new ProjectDB(project, SILENT_LOGGER), reads: 'serving', signal },
      async ({ history }) => {
        const base = await history.snapshot(signal);
        const revision = await history.publish(
          new DeploymentPlan({
            base,
            content: [
              ...[...base.content.entries.values()].map(({ path, hash }) => ({ path, hash })),
              withHash({ path: '@frames/c.frame.json', contents: { string: frameJSON('c1') } }),
            ],
            author: { name: 'op', username: 'op' },
            message: 'Add c',
            noemataVersion: '1.2.3',
            schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
          }),
          signal,
        );
        return revision.id;
      },
    );
  }

  /** Loses the head as a wiped coordinator does: the local coordinator keeps it under `.data/coordination`. */
  function loseHead(): Promise<void> {
    return rm(join(dir, '.data', 'coordination'), { recursive: true, force: true });
  }

  const restore = (revisionID: string, dryRun = false) =>
    restoreDeploymentHead({
      project,
      logger: SILENT_LOGGER,
      signal,
      revisionID,
      dryRun,
      verbose: false,
    });

  it('reports a lost head instead of hiding the published history behind a new generation 0', async () => {
    await init();
    const published = await publishGeneration1();
    await loseHead();

    const outcome = await init();
    expect(outcome).toMatchObject({
      lost: { stored: 2, revision: { id: published, generation: 1, message: 'Add c' } },
    });
    expect(await served()).toEqual({});
  });

  it('restores the head it is given, and accepts the same restore again', async () => {
    await init();
    const published = await publishGeneration1();
    await loseHead();

    expect(await restore(published)).toMatchObject({ id: published });
    expect(await served()).toEqual({
      ...SETTINGS,
      '@frames/a.frame.json': frameJSON('a1'),
      '@frames/c.frame.json': frameJSON('c1'),
    });
    expect(await restore(published)).toMatchObject({ id: published });
    expect(await init()).toMatchObject({ current: { revision: { id: published } } });
  });

  it('attaches to later revisions without installing resources and allows configuration preparation', async () => {
    await init();
    const published = await publishGeneration1();
    vi.mocked(withProjectResources).mockClear();
    expect(await init()).toMatchObject({ current: { revision: { id: published } } });
    expect(withProjectResources).not.toHaveBeenCalled();
    expect(
      await prepareDeployment({
        project,
        logger: SILENT_LOGGER,
        signal,
        version: '1.2.4',
        adoption: new AdoptionPolicy(false, null),
      }),
    ).toMatchObject({ current: { revision: { id: published, generation: 1 } } });
  });

  it('previews recovery without restoring the missing head', async () => {
    await init();
    const published = await publishGeneration1();
    await loseHead();
    expect(await restore(published, true)).toMatchObject({ id: published, generation: 1 });
    expect(await served()).toEqual({});
  });

  it('refuses to restore over a head that names another revision', async () => {
    const first = await init();
    await publishGeneration1();
    const generation0 = 'initialized' in first ? first.initialized.revision.id : '';

    await expect(restore(generation0)).rejects.toSatisfy(DeploymentHeadExistsError.is);
  });

  it('adopts disk files again where only local generation-0 revisions remain', async () => {
    await init();
    await loseHead();

    expect(await init()).toMatchObject({ initialized: { revision: { generation: 0 } } });
  });
});
