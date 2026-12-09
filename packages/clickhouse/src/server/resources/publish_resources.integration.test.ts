import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import {
  publishDraft,
  type PublishDraftOptions,
  type PublicationInstallation,
} from '@noemata/cwd/deployment/publication';
import { withHash } from '@noemata/cwd/file_system';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { DiskLayer } from '@noemata/cwd/host/disk_layer';
import { DiskRevisionTrees } from '@noemata/cwd/host/disk_revision_trees';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import {
  publicationResources,
  reinstallResources,
  storedRevisionInstallation,
} from '../../shared/db/resources/publication_resources.ts';
import { coordinatorInstallLock } from '../../shared/db/resources/resource_install_lock.ts';
import {
  ClickHouseResourceInstaller,
  NO_ADOPTIONS,
  RETIRED_RETENTION_MS,
} from '../../shared/db/resources/resource_installer.ts';
import {
  MissingResourceGrantsError,
  ResourceInstallLockedError,
} from '../../shared/db/resources/resource_install_errors.ts';
import { isEmptyPrune, pruneResources } from '../../shared/db/resources/prune_resources.ts';
import { ledgerRollups } from '../../shared/db/resources/resource_ledger.ts';
import { fileResourceLedger } from '../../shared/db/resources/resource_ledger_store.ts';
import { rollupPhysicalName } from '../../shared/db/rollup/rollup_plan.ts';
import { clickhouseResourceSQL, type ResourceSQL } from '../../shared/db/resources/resource_sql.ts';
import { createTestClient } from '../../shared/testing/test_client.ts';
import { uniqueTestPrefix } from '../../shared/testing/unique_test_prefix.ts';

const logger = new ServerLoggerProvider({ level: 'error' }).get();
const DAY = 24 * 60 * 60_000;
/** Noon of the previous UTC day keeps backfill rows before the server cutover. */
const NOW = Math.floor(Date.now() / DAY) * DAY - DAY / 2;
const FRAME = '@frames/views/traces/index.frame.json';
const RESOURCES = '@frames/views/traces/spans.resources.json';

let client: ClickHouseClientLike;
let sql: ResourceSQL;
let root: string;
/** The test connection's database, which qualifies bare table names in the ledger. */
let database: string;
const lifetime = new AbortController();
const signal = lifetime.signal;

beforeAll(async () => {
  client = createTestClient();
  sql = clickhouseResourceSQL(client);
  root = await mkdtemp(join(tmpdir(), 'noemata-publish-resources-'));
  const [row] = await sql.query<{ database: string }>(
    'SELECT currentDatabase() AS database',
    {},
    signal,
  );
  database = row!.database;
});

afterAll(async () => {
  lifetime.abort();
  await client.close();
  await rm(root, { force: true, recursive: true });
});

describe('publishing a revision that declares a rollup', () => {
  it.each(['install', 'activate', 'converge', 'initial'] as const)(
    'resumes after a failure in %s and serves installed resources',
    async (phase) => {
      const prefix = uniqueTestPrefix('publish');
      const source = `${prefix}_spans`;
      const deployment = `${prefix}_ns`;
      await sql.command(
        `CREATE TABLE ${source} (Timestamp DateTime64(9), ServiceName LowCardinality(String), StatusCode String)
       ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
        signal,
      );
      await sql.command(
        `INSERT INTO ${source} SELECT fromUnixTimestamp64Milli(toInt64(${NOW} - number * 600000), 'UTC'),
         if(number % 2 = 0, 'cart', 'ads'), if(number % 3 = 0, 'Error', 'Ok') FROM numbers(300)`,
        signal,
      );

      const checkout = join(root, prefix, 'checkout');
      const areaLayers = createAreaLayers({
        coordinator: new LocalCoordinator({ directory: join(root, prefix, 'coordination') }),
        files: new HostWorkingDirectory({ cwd: join(root, prefix, 'deployment') }),
        areas: DEFAULT_FILE_STORE_AREAS,
      });
      const ledger = fileResourceLedger({ layers: areaLayers, database, signal });
      const history = new DeploymentHistory({
        reads: 'serving',
        deployment: 'noemata',
        layers: areaLayers,
        trees: new DiskRevisionTrees({ directory: join(root, prefix, 'trees') }),
        signal,
      });
      const author = { name: 'op', username: 'op' };
      const initial =
        phase === 'initial'
          ? null
          : await history.publish(
              new DeploymentPlan({
                base: await history.snapshot(signal),
                content: [],
                author,
                message: 'Initial',
                noemataVersion: '0.0.0-test',
                schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
              }),
              signal,
            );
      const put = async (path: string, value: unknown) => {
        await mkdir(dirname(join(checkout, path)), { recursive: true });
        await writeFile(join(checkout, path), JSON.stringify(value));
      };
      await put(FRAME, {
        view: {
          tables: {
            spans: {
              table: {
                from: source,
                timestamp: 'Timestamp',
                with: { Requests: 'count()', Errors: "countIf(StatusCode = 'Error')" },
              },
            },
          },
        },
      });
      await put(RESOURCES, {
        resources: {
          by_service: {
            enabled: true,
            rollup: {
              async: phase === 'converge',
              from: 'spans',
              dimensions: ['ServiceName'],
              measures: ['Requests', 'Errors'],
              variants: { '1m': { grain: '1m' } },
            },
          },
        },
      });

      let now = NOW;
      let fail = true;
      const installer = new ClickHouseResourceInstaller({
        sql: {
          query: (statement, parameters, signal) => sql.query(statement, parameters, signal),
          command: async (statement, signal) => {
            const trigger =
              phase === 'install' || phase === 'initial'
                ? 'CREATE MATERIALIZED VIEW'
                : 'CREATE OR REPLACE VIEW';
            if (fail && statement.includes(trigger)) {
              fail = false;
              throw new Error(`Injected ${phase} failure`);
            }
            await sql.command(statement, signal);
          },
        },
        ledger,
        deployment,
        database,
        logger,
        clock: {
          now: async () => now,
          sleep: async (ms) => {
            now += ms;
          },
        },
        onProgress: () => {},
      });
      const resourceOptions = {
        installer,
        lock: coordinatorInstallLock({
          coordinator: new LocalCoordinator({ directory: join(root, prefix, 'install-lock') }),
          deployment,
          holder: 'test',
        }),
        onPlan: () => {},
        credentials: null,
        adoption: NO_ADOPTIONS,
      };
      const install = publicationResources(resourceOptions);
      const ledgerStates = async () =>
        ledgerRollups((await ledger.read([source], signal))[0]!).map((entry) => entry.state);
      const activations: { head: string | null; ledger: string[] }[] = [];

      const publication: PublishDraftOptions = {
        draft: new DiskLayer({ cwd: checkout, changes: null, ignore: () => false, signal }),
        history,
        author,
        message: 'Rollup',
        noemataVersion: '0.0.0-test',
        rewrite: null,
        schema: async () => ({ schema_version: SERVED_SCHEMA_VERSIONS.newest }),
        dryRun: false,
        bumpRequiredVersion: false,
        validate: null,
        contents: null,
        install: async (directory, installSignal, mode) => {
          const installation = await install(directory, installSignal, mode);
          return {
            activate: async (activateSignal) => {
              activations.push({
                head: await history.headID(activateSignal),
                ledger: await ledgerStates(),
              });
              await installation.activate(activateSignal);
            },
            settle: (settleSignal) => installation.settle(settleSignal),
            release: () => installation.release(),
          };
        },
        signal,
      };
      const initialPlan =
        phase === 'initial'
          ? new DeploymentPlan({
              base: await history.snapshot(signal),
              content: await Promise.all(
                [FRAME, RESOURCES].map(async (path) =>
                  withHash({
                    path,
                    contents: { string: await readFile(join(checkout, path), 'utf8') },
                  }),
                ),
              ),
              author,
              message: 'Initial resources',
              noemataVersion: '0.0.0-test',
              schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
            })
          : null;
      const publish = async () => {
        if (initialPlan === null) {
          return publishDraft(publication);
        }
        const installation: { current: PublicationInstallation | null } = { current: null };
        try {
          const revision = await history.publish(initialPlan, signal, async (signal) => {
            installation.current = await storedRevisionInstallation(
              resourceOptions,
              history,
              initialPlan.revision.id,
              signal,
            );
            activations.push({ head: await history.headID(signal), ledger: await ledgerStates() });
            await installation.current.activate(signal);
          });
          await installation.current?.settle(signal);
          return { published: revision };
        } finally {
          await installation.current?.release();
        }
      };
      await expect(publish()).rejects.toThrow(`Injected ${phase} failure`);
      const failedHead = await history.headID(signal);
      expect(failedHead === (initial?.id ?? null)).toBe(phase !== 'converge');
      if (phase === 'converge') {
        await put(RESOURCES, { unpublished: true });
        await reinstallResources(resourceOptions, history, signal, 'plan');
        await reinstallResources(resourceOptions, history, signal, 'install');
        expect(await history.headID(signal)).toBe(failedHead);
      } else {
        const result = await publish();
        expect('published' in result).toBe(true);
        expect(activations).toEqual(
          Array.from({ length: phase === 'activate' ? 2 : 1 }, () => ({
            head: initial?.id ?? null,
            ledger: ['ready'],
          })),
        );
      }
      expect(await ledgerStates()).toEqual(['ready']);
      expect(await history.headID(signal)).not.toBe(initial?.id ?? null);
      const [stable] = await sql.query<{ requests: string | number }>(
        `SELECT toUInt64(sum(Requests__0)) AS requests FROM ${deployment}.noemata_rollup_${rollupPhysicalName(RESOURCES, 'by_service/1m')}`,
        {},
        signal,
      );
      expect(Number(stable!.requests)).toBe(300);
    },
  );
});

describe('planning the resources of a stored revision', () => {
  it('refuses a user without the grants that installing them needs', async () => {
    const prefix = uniqueTestPrefix('plan_grants');
    const source = `${prefix}_spans`;
    await sql.command(
      `CREATE TABLE ${source} (Timestamp DateTime64(9), ServiceName LowCardinality(String), StatusCode String)
       ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
      signal,
    );
    const areaLayers = createAreaLayers({
      coordinator: new LocalCoordinator({ directory: join(root, prefix, 'coordination') }),
      files: new HostWorkingDirectory({ cwd: join(root, prefix, 'deployment') }),
      areas: DEFAULT_FILE_STORE_AREAS,
    });
    const history = new DeploymentHistory({
      reads: 'serving',
      deployment: 'noemata',
      layers: areaLayers,
      trees: new DiskRevisionTrees({ directory: join(root, prefix, 'trees') }),
      signal,
    });
    const file = (path: string, value: unknown) =>
      withHash({ path, contents: { string: JSON.stringify(value) } });
    await history.publish(
      new DeploymentPlan({
        base: await history.snapshot(signal),
        content: [
          file(FRAME, {
            view: {
              tables: {
                spans: {
                  table: { from: source, timestamp: 'Timestamp', with: { Requests: 'count()' } },
                },
              },
            },
          }),
          file(RESOURCES, {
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
        ],
        author: { name: 'op', username: 'op' },
        message: 'Rollup',
        noemataVersion: '0.0.0-test',
        schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
      }),
      signal,
    );
    const commands: string[] = [];
    const plan = (grants: 'held' | 'missing') =>
      reinstallResources(
        {
          installer: new ClickHouseResourceInstaller({
            sql: {
              async query<T>(
                statement: string,
                parameters: Record<string, unknown>,
                signal: AbortSignal,
              ) {
                if (grants === 'missing' && statement.startsWith('CHECK GRANT')) {
                  return [{ result: 0 }] as T[];
                }
                return sql.query<T>(statement, parameters, signal);
              },
              command: async (statement) => {
                commands.push(statement);
              },
            },
            ledger: fileResourceLedger({ layers: areaLayers, database, signal }),
            deployment: `${prefix}_ns`,
            database,
            logger,
            clock: { now: async () => NOW, sleep: async () => {} },
            onProgress: () => {},
          }),
          lock: coordinatorInstallLock({
            coordinator: new LocalCoordinator({ directory: join(root, prefix, 'install-lock') }),
            deployment: `${prefix}_ns`,
            holder: 'test',
          }),
          onPlan: () => {},
          credentials: null,
          adoption: NO_ADOPTIONS,
        },
        history,
        signal,
        'plan',
      );

    await expect(plan('missing')).rejects.toSatisfy(MissingResourceGrantsError.is);
    await expect(plan('held')).resolves.toBeUndefined();
    expect(commands).toEqual([]);
  });
});

describe('pruning the resources of the head revision', () => {
  it('plans under the lock, retires an undeclared rollup, and drops it after its retention', async () => {
    const prefix = uniqueTestPrefix('prune');
    const source = `${prefix}_spans`;
    const deployment = `${prefix}_ns`;
    await sql.command(
      `CREATE TABLE ${source} (Timestamp DateTime64(9), ServiceName LowCardinality(String), StatusCode String)
       ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
      signal,
    );
    const areaLayers = createAreaLayers({
      coordinator: new LocalCoordinator({ directory: join(root, prefix, 'coordination') }),
      files: new HostWorkingDirectory({ cwd: join(root, prefix, 'deployment') }),
      areas: DEFAULT_FILE_STORE_AREAS,
    });
    const history = new DeploymentHistory({
      reads: 'serving',
      deployment: 'noemata',
      layers: areaLayers,
      trees: new DiskRevisionTrees({ directory: join(root, prefix, 'trees') }),
      signal,
    });
    const file = (path: string, value: unknown) =>
      withHash({ path, contents: { string: JSON.stringify(value) } });
    const frame = file(FRAME, {
      view: {
        tables: {
          spans: { table: { from: source, timestamp: 'Timestamp', with: { Requests: 'count()' } } },
        },
      },
    });
    const publish = async (content: ReturnType<typeof file>[], message: string) =>
      history.publish(
        new DeploymentPlan({
          base: await history.snapshot(signal),
          content,
          author: { name: 'op', username: 'op' },
          message,
          noemataVersion: '0.0.0-test',
          schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
        }),
        signal,
      );
    await publish(
      [
        frame,
        file(RESOURCES, {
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
      ],
      'Rollup',
    );
    const installer = (nowMs: number) =>
      new ClickHouseResourceInstaller({
        sql,
        ledger: fileResourceLedger({ layers: areaLayers, database, signal }),
        deployment,
        database,
        logger,
        clock: { now: async () => nowMs, sleep: async () => {} },
        onProgress: () => {},
      });
    const coordinator = new LocalCoordinator({ directory: join(root, prefix, 'install-lock') });
    const lock = (holder: string) => coordinatorInstallLock({ coordinator, deployment, holder });
    await reinstallResources(
      {
        installer: installer(NOW),
        lock: lock('publish'),
        onPlan: () => {},
        credentials: null,
        adoption: NO_ADOPTIONS,
      },
      history,
      signal,
      'install',
    );
    await publish([frame], 'Drop the rollup');
    const rollupTables = async () =>
      (
        await sql.query<{ name: string }>(
          `SELECT name FROM system.tables WHERE database = {database:String} AND name LIKE 'noemata_rollup%' ORDER BY name`,
          { database: deployment },
          signal,
        )
      ).map(({ name }) => name);
    const states = async () =>
      ledgerRollups(
        (
          await fileResourceLedger({ layers: areaLayers, database, signal }).read(
            [`${database}.${source}`],
            signal,
          )
        )[0]!,
      ).map(({ state }) => state);
    const prune = (nowMs: number, dryRun: boolean) =>
      pruneResources({
        installer: installer(nowMs),
        lock: lock('prune'),
        history,
        credentials: null,
        dryRun,
        onPlan: () => {},
        signal,
      });
    const summary = (plan: Awaited<ReturnType<typeof prune>>) => ({
      empty: isEmptyPrune(plan),
      retiring: plan.retiring.map((object) => ('rollup' in object ? 'rollup' : 'accelerator')),
      drops: plan.drops.flatMap(({ steps }) => steps.map((step) => Object.keys(step)[1])),
    });

    // Another installation holds the lock: a dry run plans without it, and a prune refuses.
    const held = await lock('publish').acquire(signal);
    const dryRun = summary(await prune(NOW, true));
    await expect(prune(NOW, false)).rejects.toSatisfy(ResourceInstallLockedError.is);
    await held.release();
    const installed = { tables: await rollupTables(), states: await states() };

    const retired = summary(await prune(NOW, false));
    const retiredStates = await states();
    const expired = summary(await prune(NOW + RETIRED_RETENTION_MS + 3_600_000, false));
    expect({
      dryRun,
      installed,
      retired,
      retiredStates,
      expired,
      after: { tables: await rollupTables(), states: await states() },
    }).toEqual({
      dryRun: { empty: false, retiring: ['rollup'], drops: [] },
      installed: { tables: installed.tables, states: ['ready'] },
      retired: { empty: false, retiring: ['rollup'], drops: [] },
      retiredStates: ['retired'],
      expired: {
        empty: false,
        retiring: [],
        drops: ['metadata', 'ledger', 'metadata', 'drain', 'metadata', 'ledger'],
      },
      after: { tables: [], states: [] },
    });
    expect(installed.tables.length).toBeGreaterThan(0);
  });
});
