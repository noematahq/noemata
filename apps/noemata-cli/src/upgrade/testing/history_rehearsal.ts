import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { ClickHouseChannel } from '@noemata/clickhouse/client/channel.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { File } from '@noemata/cwd/file_system';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { checkoutLayer } from '@noemata/cwd/host/checkout_layer';
import {
  DEFAULT_FILE_STORE_AREAS,
  RESOURCE_LEDGER_AREA,
  areaScope,
} from '@noemata/cwd/file_store/areas';
import { textContents } from '@noemata/cwd/file_system';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import { FileWorkflowStore } from '@noemata/workflows/server/store/file_workflow_store.ts';
import { workflowStoreValue } from '@noemata/workflows/server/store/workflow_store.ts';
import { withProjectDB } from '../../project/db/project_db.ts';
import { withProjectDeployment } from '../../project/deployment/with_project_deployment.ts';
import { upgradeDeploymentStorage } from '../../project/deployment/initialize_deployment.ts';
import { writeServiceConfigs } from '../../services/write_service_configs.ts';
import { resolveProjectIntegrations } from '../../init/integration_contributions.ts';
import { framePackEntry } from '../../init/apply_integrations.ts';
import { UPGRADE_SCRIPTS } from '../migration_registry.ts';
import { corePackEntries } from '../../init/core_pack.ts';
import { checkoutDraft } from '../../checkout/checkout_draft.ts';
import { readUpgradeFiles } from '../staged_files.ts';
import { withInterruptSignal } from '../../util/with_interrupt_signal.ts';
import { ensureClickHouseInstalled } from '../../services/clickhouse/install.ts';
import { DEFAULT_CLICKHOUSE_VERSION } from '../../services/clickhouse/defaults.ts';
import { installHistoricalPacks } from './historical_packs.ts';
import { scratchClickHouse } from './scratch_clickhouse.ts';

const exec = promisify(execFile);
const repository = fileURLToPath(new URL('../../../../../', import.meta.url));
const entry = join(repository, 'apps/noemata-cli/src/main.ts');
/**
 * The builds the rehearsal upgrades from: the commit of the last canary
 * published before the first release (`0.1.0-canary-6368d78ae4…`), then every
 * minor release. `name` forms the scratch database and directory names.
 *
 * The public repository holds one commit per release, so it lacks the canary
 * commit. The rehearsal skips a `developmentOnly` source whose commit is
 * absent from the checkout.
 */
const sources = [
  { name: 'canary', ref: '6368d78ae4', developmentOnly: true },
  { name: 'release_0_2_0', ref: 'noemata@0.2.0', developmentOnly: false },
  { name: 'release_0_3_0', ref: 'noemata@0.3.0', developmentOnly: false },
];
/** A shipped detector that builds a 30-day baseline, the longest initialization of the packs. */
const initializingRef =
  '@frames/@otel_collector/detectors.workflows.json#collector_version_changed';
const fileHashes = (files: readonly File[]) =>
  Object.fromEntries(files.map(({ path, hash }) => [path, hash]));

/** Whether `ref` names a commit in the checkout's repository. */
async function hasCommit(ref: string): Promise<boolean> {
  try {
    await exec('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: repository });
    return true;
  } catch {
    return false;
  }
}

/** Reads an authored JSON file without the `$schema` stamp a checkout writes. */
async function authoredJSON(file: string): Promise<unknown> {
  const { $schema: _schema, ...authored } = JSON.parse(await readFile(file, 'utf8')) as Record<
    string,
    unknown
  >;
  return authored;
}

/**
 * Lists the tables of every import of `historical` that omits `tables`, from
 * the same import of `current`. The upgrade refuses such an import and the
 * operator lists its tables by hand.
 */
function listImportTables(historical: string, current: string): string {
  const frame = JSON.parse(historical) as {
    view: { imports: Record<string, { tables?: string[] }> };
  };
  const listed = (JSON.parse(current) as typeof frame).view.imports;
  for (const [id, entry] of Object.entries(frame.view.imports)) {
    entry.tables ??= listed[id]!.tables;
  }
  return JSON.stringify(frame, null, 2);
}

await withInterruptSignal(async (signal) => {
  const root = await mkdtemp(join(tmpdir(), 'noemata-upgrade-history-'));
  process.stdout.write(`Scratch directory: ${root}\n`);
  try {
    // The binary a new project runs, installed when no installed version satisfies the pin.
    const binary =
      process.argv[2] ??
      (await ensureClickHouseInstalled(DEFAULT_CLICKHOUSE_VERSION, join(root, 'versions.lock')));
    await using server = await scratchClickHouse(binary, join(root, 'server'), signal);
    const channel = new ClickHouseChannel({ hosts: server.url, coordination: 'none' });
    try {
      const sql = channel.as({
        auth: { username: 'default', password: '' },
        database: 'default',
      }).resources;
      process.env.NOEMATA_USERNAME = 'default';
      process.env.NOEMATA_PASSWORD = '';
      process.env.NOEMATA_INSTANCE_IDENTITY_USERNAME = 'unused_identity';
      process.env.NOEMATA_INSTANCE_IDENTITY_PASSWORD = 'unused_identity';
      for (const { name, ref, developmentOnly } of sources) {
        if (developmentOnly && !(await hasCommit(ref))) {
          process.stdout.write(
            `Skipped ${name}: commit ${ref} exists only in the development repository.\n`,
          );
          continue;
        }
        const archiveRoot = join(root, name, 'source');
        await mkdir(archiveRoot, { recursive: true });
        const archive = join(root, name, 'source.tar');
        await exec(
          'git',
          [
            'archive',
            '--output',
            archive,
            ref,
            'packages/integrations',
            'packages/integration-docker',
            'packages/docs/content',
          ],
          { cwd: repository },
        );
        await exec('tar', ['-xf', archive, '-C', archiveRoot]);
        const integrationRoot = join(archiveRoot, 'packages/integrations');
        await symlink(
          join(repository, 'packages/integrations/node_modules'),
          join(integrationRoot, 'node_modules'),
        );
        const dockerRoot = join(archiveRoot, 'packages/integration-docker');
        await symlink(
          join(repository, 'packages/integration-docker/node_modules'),
          join(dockerRoot, 'node_modules'),
        );
        const database = `upgrade_${name}`;
        await sql.command(`CREATE DATABASE ${database}`, signal);
        const project: Project = {
          name,
          dir: join(root, name, 'workspace'),
          config: {
            db: { clickhouse: { external: { hosts: server.url, default_database: database } } },
            deployment: { name: database },
            fs: { remote: { disk: true } },
            app: { external: { hosts: 'http://127.0.0.1:3210' } },
            collect: {},
            agents: false,
            integrations: {
              packages: {
                '@noemata/integrations': {},
                '@noemata/integration-docker': {},
              },
              installed: {
                docker: {},
                claude_code: {},
                codex: {},
                hostmetrics: {},
                otel_collector: {},
              },
              skills: false,
              external_edits: false,
            },
          },
          local: {},
          worktreeName: null,
        };
        const put = async (file: string, text: string) => {
          await mkdir(dirname(join(project.dir, file)), { recursive: true });
          await writeFile(join(project.dir, file), text);
        };
        await put('noemata.json', JSON.stringify(project.config));
        await mkdir(join(project.dir, 'node_modules/@noemata'), { recursive: true });
        const link = join(project.dir, 'node_modules/@noemata/integrations');
        await symlink(integrationRoot, link);
        const dockerLink = join(project.dir, 'node_modules/@noemata/integration-docker');
        await symlink(dockerRoot, dockerLink);
        const loaded = await resolveProjectIntegrations(project);
        assert.deepEqual(loaded.problems, []);
        const packs = [
          ...corePackEntries().map((pack) => ({
            ...pack,
            pack: { dir: join(integrationRoot, 'core', pack.packDir) },
          })),
          ...loaded.enabled.flatMap((integration) =>
            framePackEntry({
              ...integration,
              frameOverlays:
                integration.id === 'noemata' ? [join(archiveRoot, 'packages/docs/content')] : [],
            }),
          ),
        ];
        const version = JSON.parse(
          (
            await exec(
              'git',
              ['show', `${ref}:packages/cwd/src/shared/deployment/deployment_schema_version.json`],
              { cwd: repository },
            )
          ).stdout,
        ).schema_version as number;
        await installHistoricalPacks(packs, project.dir, version);
        const custom = '@frames/history';
        const hooksFrame = 'claude_code/frames/hooks/index.frame.json';
        await put(
          `${custom}/hooks/index.frame.json`,
          listImportTables(
            await readFile(join(integrationRoot, hooksFrame), 'utf8'),
            await readFile(join(repository, 'packages/integrations', hooksFrame), 'utf8'),
          ),
        );
        await put(
          `${custom}/hooks/hooks.templates.json`,
          await readFile(
            join(integrationRoot, 'claude_code/frames/hooks/hooks.templates.json'),
            'utf8',
          ),
        );
        await put(
          `${custom}/index.frame.json`,
          JSON.stringify({
            view: { tables: { samples: { table: { from: 'samples', timestamp: 'Timestamp' } } } },
          }),
        );
        await put(
          `${custom}/index.page.json`,
          JSON.stringify({
            title: 'History',
            page: {
              '@block/table': {
                from: { '@expr/query': { from: 'samples', select: ['Value'] } },
              },
            },
          }),
        );
        await put(
          `${custom}/samples.resources.json`,
          JSON.stringify({
            resources: {
              twice: {
                enabled: true,
                column: { table: 'samples', expression: 'Value * 2', type: 'UInt64' },
              },
            },
          }),
        );
        await put(
          `${custom}/probe.workflows.json`,
          JSON.stringify({
            workflows: {
              probe: {
                title: 'Persistent probe',
                enabled: true,
                schedule: false,
                execute: { steps: [{ '@expr/literal': { '@expr/from_secret': 'opaque' } }] },
              },
            },
          }),
        );
        await sql.command(
          `CREATE TABLE ${database}.samples (Timestamp DateTime64(3), Value UInt64) ENGINE = MergeTree ORDER BY Timestamp`,
          signal,
        );
        await sql.command(`INSERT INTO ${database}.samples VALUES (now64(3), 21)`, signal);
        await writeServiceConfigs(project);
        await put('config/server/server.overrides.yml', 'coordination:\n  clickhouse_keeper: {}\n');
        const draft = checkoutDraft(project.dir, signal);
        const files = await readUpgradeFiles(checkoutLayer(draft), signal);

        const withDeployment = <T>(fn: Parameters<typeof withProjectDeployment<T>>[1]) =>
          withProjectDB({ project, logger: SILENT_LOGGER }, (db) =>
            withProjectDeployment({ db, reads: 'publishing', signal }, fn),
          );
        await withDeployment(async (deployment) => {
          await deployment.ensureCoordination(signal);
          await upgradeDeploymentStorage(deployment, SILENT_LOGGER, signal);
          await deployment.history.publish(
            new DeploymentPlan({
              base: await deployment.history.snapshot(signal),
              content: files,
              author: { name: 'default', username: 'default' },
              message: `Historical packs ${ref}`,
              // No migrations are recorded, as in a deployment that `noemata init` created at this build.
              noemataVersion: ref,
              schema: { schema_version: version },
            }),
            signal,
          );
        });
        await draft.settle({ published: files, deleted: [], revision: { at: null } }, signal);
        await put('unpublished.md', 'Publish this reviewed draft.');
        const legacyConfig = JSON.stringify({
          ...project.config,
          agents: { claude_code: { fast_model: 'sonnet' } },
          autostart: false,
        });
        await put('noemata.json', legacyConfig);
        const workflowRef = '@frames/history/probe.workflows.json#probe';
        const baselineState = { entries: { checkpoint: { value: 1 } } };
        /** The saved state of the initializing detector and whether a continuation is saved. */
        const initialization = () =>
          withDeployment(async ({ areaLayers }) => {
            const store = new FileWorkflowStore({ layers: areaLayers, signal });
            const position = workflowStoreValue((await store.read([initializingRef]))[0]!);
            const saved = workflowStoreValue((await store.load([position]))[0]!);
            return {
              continuing: position.continuing,
              continuation: saved.continuation !== null,
              state: saved.state,
            };
          });
        const workflowState = await withDeployment(async ({ areaLayers }) => {
          const store = new FileWorkflowStore({ layers: areaLayers, signal });
          const position = workflowStoreValue((await store.read([workflowRef]))[0]!);
          const admitted = workflowStoreValue(
            (
              await store.admit([{ position, occurrence: '2026-10-10T00:00:00.000Z', version: 1 }])
            )[0]!,
          );
          workflowStoreValue(
            (
              await store.commit([
                {
                  position: admitted,
                  state: null,
                  continuation: null,
                  catchUpFrom: '2026-10-10T00:00:00.000Z',
                  signal,
                },
              ])
            )[0]!,
          );
          const initializing = workflowStoreValue((await store.read([initializingRef]))[0]!);
          const started = workflowStoreValue(
            (
              await store.admit([
                { position: initializing, occurrence: '2026-10-10T00:00:00.000Z', version: 1 },
              ])
            )[0]!,
          );
          workflowStoreValue(
            (
              await store.commit([
                {
                  position: started,
                  state: baselineState,
                  continuation: {
                    definitionHash: ref,
                    window: null,
                    completed: [],
                    progress: { value: 1 },
                  },
                  catchUpFrom: null,
                  signal,
                },
              ])
            )[0]!,
          );
          return store.read([workflowRef]);
        });
        await rm(link);
        await symlink(join(repository, 'packages/integrations'), link);
        await rm(dockerLink);
        await symlink(join(repository, 'packages/integration-docker'), dockerLink);
        process.stdout.write(
          `${ref}: schema ${version}; ${files.length} files; ${packs.length} linked packs\n`,
        );
        const second = join(root, name, 'second-workspace');
        await cp(project.dir, second, { recursive: true });
        const cliAt = async (directory: string, ...args: string[]) => {
          try {
            const result = await exec(process.execPath, [entry, ...args, '--project', directory], {
              cwd: repository,
              timeout: 180_000,
              maxBuffer: 20_000_000,
              signal,
            });
            await writeFile(
              join(root, name, `${args.join('-')}.log`),
              result.stdout + result.stderr,
            );
            return result.stdout;
          } catch (error) {
            if (typeof error === 'object' && error !== null && 'stdout' in error) {
              process.stderr.write(String(error.stdout));
            }
            throw error;
          }
        };
        const cli = (...args: string[]) => cliAt(project.dir, ...args);
        const before = await withDeployment(({ history }) => history.headID(signal));
        const tablesBefore = await sql.query(
          `SELECT name, create_table_query FROM system.tables WHERE database='${database}' ORDER BY name`,
          {},
          signal,
        );
        const workspaceBefore = await readUpgradeFiles(draft, signal);
        const ledgerText = () =>
          withDeployment(async ({ areaLayers }) => {
            const ledger = new LayeredWorkingDirectory({
              layers: areaLayers,
              scope: areaScope(DEFAULT_FILE_STORE_AREAS, RESOURCE_LEDGER_AREA),
              contents: null,
              onRefreshError: () => {},
              signal,
            });
            const { next } = await ledger.refresh(signal);
            return Object.fromEntries(
              (await ledger.contents.read([...next.entries.values()], signal)).map((file) => [
                file.path,
                textContents(file.contents),
              ]),
            );
          });
        const ledgersBefore = await ledgerText();
        const plan = await cli('upgrade', '--dry-run', '--confirm-workflows-stopped');
        assert(plan.includes(initializingRef), 'The plan must list the initializing detector');
        assert.deepEqual(await initialization(), {
          continuing: true,
          continuation: true,
          state: baselineState,
        });
        assert.deepEqual(await ledgerText(), ledgersBefore);
        assert.deepEqual(
          fileHashes(await readUpgradeFiles(draft, signal)),
          fileHashes(workspaceBefore),
        );
        await assert.rejects(readFile(join(project.dir, '.data/upgrade.json')), { code: 'ENOENT' });
        assert.equal(await readFile(join(project.dir, 'noemata.json'), 'utf8'), legacyConfig);
        assert.deepEqual(
          await sql.query(
            `SELECT name, create_table_query FROM system.tables WHERE database='${database}' ORDER BY name`,
            {},
            signal,
          ),
          tablesBefore,
        );
        assert.equal(await withDeployment(({ history }) => history.headID(signal)), before);
        await assert.rejects(
          exec(
            process.execPath,
            [entry, 'upgrade', '--confirm-workflows-stopped', '--project', project.dir],
            {
              cwd: repository,
              timeout: 180_000,
              maxBuffer: 20_000_000,
              signal,
            },
          ),
          (error: unknown) => {
            assert(error !== null && typeof error === 'object' && 'stdout' in error);
            assert.match(String(error.stdout), /Approval is required/);
            return true;
          },
        );
        assert.equal(await withDeployment(({ history }) => history.headID(signal)), before);
        await cli('upgrade', '--confirm-workflows-stopped', '--yes');
        const after = await withDeployment(({ history }) => history.snapshot(signal));
        assert.notEqual(after.revision?.id, before);
        assert.deepEqual(
          after.revision?.migrations,
          UPGRADE_SCRIPTS.map(({ id }) => id),
        );
        assert.equal(after.revision?.author.username, 'default');
        // The upgrade discards the initialization progress and keeps the detector's state.
        assert.deepEqual(await initialization(), {
          continuing: false,
          continuation: false,
          state: baselineState,
        });

        assert.deepEqual(
          await withDeployment(({ areaLayers }) =>
            new FileWorkflowStore({ layers: areaLayers, signal }).read([workflowRef]),
          ),
          workflowState,
        );
        const columns = await sql.query<{ name: string }>(
          `SELECT name FROM system.columns WHERE database='${database}' AND table='samples' ORDER BY name`,
          {},
          signal,
        );
        assert(columns.length > 2, 'The enabled column resource must be installed');
        assert.deepEqual(await sql.query(`SELECT Value FROM ${database}.samples`, {}, signal), [
          { Value: 21 },
        ]);
        assert.equal(after.content.entries.has('unpublished.md'), true);
        assert.equal(
          await readFile(join(project.dir, 'unpublished.md'), 'utf8'),
          'Publish this reviewed draft.',
        );
        await cli('run', 'history', '--json');
        await cliAt(second, 'upgrade', '--yes');
        // The second workspace fetched the file, so only its copy has a `$schema` stamp.
        assert.deepEqual(
          await authoredJSON(join(second, '@frames/history/hooks/hooks.templates.json')),
          await authoredJSON(join(project.dir, '@frames/history/hooks/hooks.templates.json')),
        );
        assert.equal(
          await withDeployment(({ history }) => history.headID(signal)),
          after.revision?.id,
        );
        await cli('upgrade', '--confirm-workflows-stopped', '--yes');
        assert.equal(
          await withDeployment(({ history }) => history.headID(signal)),
          after.revision?.id,
        );
        process.stdout.write(
          `${ref}: dry-run, upgrade, render and repeat passed; ${after.content.entries.size} served files\n`,
        );
      }
    } finally {
      await channel.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
