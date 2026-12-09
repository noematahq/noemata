import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ClickHouseResourceInstaller } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import {
  fakeClock,
  fakeResourceSQL,
} from '@noemata/clickhouse/shared/testing/fake_resource_sql.ts';
import { memoryResourceLedger } from '@noemata/clickhouse/shared/testing/memory_resource_ledger.ts';
import { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { withHash } from '@noemata/cwd/file_system';
import { DiskLayer } from '@noemata/cwd/host/disk_layer';
import { DiskRevisionTrees } from '@noemata/cwd/host/disk_revision_trees';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { FileWorkflowStore } from '@noemata/workflows/server/store/file_workflow_store.ts';

export const PAGE = '@frames/notes.md';

/** A workflow file with one enabled workflow named `check` that runs every minute. */
export const CHECK_WORKFLOW = JSON.stringify({
  workflows: {
    check: {
      title: 'Check',
      enabled: true,
      schedule: { every: '1m' },
      execute: { steps: [{ '@expr/literal': 1 }] },
    },
  },
});

/**
 * A deployment on disk that serves one revision with {@link PAGE}, and a
 * checkout whose draft records that revision as its base.
 */
export interface DraftFixture {
  history: DeploymentHistory;
  draft: DiskLayer;
  workflowStore: FileWorkflowStore;
  lifetime: AbortController;
  /** Writes a file of the checkout. */
  put(path: string, contents: string): Promise<void>;
  /** Publishes `contents` at `path` behind the draft's back, so the path conflicts when the draft changed it. */
  publishElsewhere(path: string, contents: string): Promise<void>;
  /** Writes `files` to the checkout, publishes them over the head, and records the revision as the draft's base. */
  publish(files: Readonly<Record<string, string>>): Promise<void>;
  /** An installer over a fake database that plans and installs nothing. */
  installer(): ClickHouseResourceInstaller;
  dispose(): Promise<void>;
}

export async function createDraftFixture(): Promise<DraftFixture> {
  const lifetime = new AbortController();
  const root = await mkdtemp(join(tmpdir(), 'noemata-draft-route-'));
  const checkout = join(root, 'checkout');
  const areaLayers = createAreaLayers({
    coordinator: new LocalCoordinator({ directory: join(root, 'coordination') }),
    files: new HostWorkingDirectory({ cwd: join(root, 'deployment') }),
    areas: DEFAULT_FILE_STORE_AREAS,
  });
  const workflowStore = new FileWorkflowStore({ layers: areaLayers, signal: lifetime.signal });
  const history = new DeploymentHistory({
    reads: 'serving',
    deployment: 'noemata',
    layers: areaLayers,
    trees: new DiskRevisionTrees({ directory: join(root, 'trees') }),
    signal: lifetime.signal,
  });
  const draft = new DiskLayer({
    cwd: checkout,
    changes: null,
    ignore: () => false,
    signal: lifetime.signal,
  });
  const put = async (path: string, contents: string): Promise<void> => {
    await mkdir(dirname(join(checkout, path)), { recursive: true });
    await writeFile(join(checkout, path), contents);
  };
  const publishElsewhere = async (path: string, contents: string): Promise<void> => {
    await history.publish(
      new DeploymentPlan({
        base: await history.snapshot(lifetime.signal),
        content: [withHash({ path, contents: { string: contents } })],
        author: { name: 'bob' },
        message: 'Elsewhere',
        noemataVersion: null,
        schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
      }),
      lifetime.signal,
    );
  };
  const publish = async (files: Readonly<Record<string, string>>): Promise<void> => {
    await Promise.all(Object.entries(files).map(([path, contents]) => put(path, contents)));
    const base = await history.snapshot(lifetime.signal);
    const plan = new DeploymentPlan({
      base,
      content: [
        ...[...base.content.entries.values()]
          .filter((entry) => !(entry.path in files))
          .map(({ path, hash }) => ({ path, hash })),
        ...Object.entries(files).map(([path, contents]) =>
          withHash({ path, contents: { string: contents } }),
        ),
      ],
      author: { name: 'jane' },
      message: 'Publish',
      noemataVersion: null,
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    await history.publish(plan, lifetime.signal);
    await draft.settle(
      { published: plan.tree(), deleted: [], revision: { at: plan.revision.id } },
      lifetime.signal,
    );
  };
  await put(PAGE, '# Notes');
  const plan = new DeploymentPlan({
    base: await history.snapshot(lifetime.signal),
    content: [withHash({ path: PAGE, contents: { string: '# Notes' } })],
    author: { name: 'init' },
    message: 'Initialize',
    noemataVersion: null,
    schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
  });
  await history.publish(plan, lifetime.signal);
  await draft.settle(
    { published: plan.tree(), deleted: [], revision: { at: plan.revision.id } },
    lifetime.signal,
  );
  return {
    history,
    draft,
    workflowStore,
    lifetime,
    put,
    publishElsewhere,
    publish,
    installer: () =>
      new ClickHouseResourceInstaller({
        sql: fakeResourceSQL([]),
        ledger: memoryResourceLedger(),
        deployment: 'noemata',
        database: 'default',
        logger: SILENT_LOGGER,
        clock: fakeClock(0),
        onProgress: () => {},
      }),
    dispose: async () => {
      lifetime.abort();
      await rm(root, { force: true, recursive: true });
    },
  };
}
