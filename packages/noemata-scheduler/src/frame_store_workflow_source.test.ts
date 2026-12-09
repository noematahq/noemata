import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkflowPosition } from '@noemata/workflows/server/store/workflow_store.ts';
import { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Logger } from '@noemata/telemetry/logger';
import { FRAME_STORE_SCOPE } from '@noemata/frames/shared/store/frame_store_scope.ts';
import { UnsupportedSchemaVersionError } from '@noemata/cwd/deployment/errors';
import { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { DiskRevisionTrees } from '@noemata/cwd/host/disk_revision_trees';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import type { File } from '@noemata/cwd/file_system';
import { withHash } from '@noemata/cwd/file_system';
import { WorkflowSourceUnavailableError } from '@noemata/workflows/server/scheduler/workflow_scheduler_errors.ts';
import type { WorkflowSelection } from '@noemata/app-config/config/app/workflows_config.ts';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { WatcherPool, type PooledWatcher } from '@noemata/deployment/watchers/watcher_pool.ts';
import { DISK_REVISION_TREES_DIR } from '@noemata/deployment/storage/open_deployment.ts';
import {
  createServerFileStorage,
  type OpenWorkingDirectory,
} from '@noemata/deployment/storage/server_file_storage.ts';
import { TEST_VIEW_DIALECT } from '@noemata/frames/shared/testing/test_view_dialect.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { fixedWorkflowRuntimeHost } from '@noemata/frames/shared/testing/workflow_instance.ts';
import {
  frameStoreWorkflowSource,
  listServedWorkflows,
  selectedDefinitions,
} from './frame_store_workflow_source.ts';

const INSTANCE = 'quiet-cedar-0a1b2c3d4e5f';

/** A disk watcher the test fires by hand, or one that cannot start. */
class ManualWatcher implements PooledWatcher {
  private readonly listeners = new Set<(paths: readonly string[]) => void>();
  private readonly startError: Error | null;
  constructor(startError: Error | null) {
    this.startError = startError;
  }
  async start(): Promise<void> {
    if (this.startError !== null) {
      throw this.startError;
    }
  }
  async dispose(): Promise<void> {}
  subscribe(listener: (paths: readonly string[]) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  fire(path: string): void {
    this.listeners.forEach((listener) => listener([path]));
  }
}

let root: string;
let lifetime: AbortController;
let definitions: OpenWorkingDirectory;
let store: FrameStore;

/**
 * Opens the directory a scheduler of `selection` reads over `root`. The
 * deployment is initialized with a generation 0 that holds `published`, as
 * `noemata init` does, so the directory lists.
 */
async function open(
  watcher: ManualWatcher,
  selection: WorkflowSelection = 'all',
  published: readonly File[] = [],
): Promise<void> {
  const selected = selectedDefinitions(selection, INSTANCE);
  const coordinator = new LocalCoordinator({ directory: join(root, '.data', 'coordination') });
  const history = new DeploymentHistory({
    reads: 'serving',
    deployment: 'noemata',
    layers: createAreaLayers({
      coordinator,
      files: new HostWorkingDirectory({ cwd: root }),
      areas: DEFAULT_FILE_STORE_AREAS,
    }),
    trees: new DiskRevisionTrees({ directory: join(root, DISK_REVISION_TREES_DIR) }),
    signal: lifetime.signal,
  });
  await history.publish(
    new DeploymentPlan({
      base: await history.snapshot(lifetime.signal),
      content: published,
      author: { name: 'test' },
      message: 'Initial revision',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    }),
    lifetime.signal,
  );
  const storage = await createServerFileStorage({
    fs: { local: {} },
    deployment: 'noemata',
    projectDir: root,
    areas: DEFAULT_FILE_STORE_AREAS,
    coordinator,
    username: 'tester',
    openFileStore: async () => {
      throw new Error('fs.local opens no file store');
    },
    watcherPool: new WatcherPool(() => watcher),
    logger: SILENT_LOGGER,
    signal: lifetime.signal,
  });
  definitions = await storage.openWorkingDirectory({
    scope: FRAME_STORE_SCOPE,
    contents: null,
    onRefreshError: (error) => {
      throw error;
    },
    draft: selected.draft,
  });
  store = new FrameStore(definitions.directory.select(FRAME_STORE_SCOPE), {
    dialect: TEST_VIEW_DIALECT,
    ...selected.store,
    credentials: null,
  });
}

beforeEach(async () => {
  lifetime = new AbortController();
  root = await mkdtemp(join(tmpdir(), 'wf-source-'));
  await mkdir(join(root, '@frames/.local'), { recursive: true });
});

afterEach(async () => {
  store.dispose();
  lifetime.abort();
  await definitions.close();
  await rm(root, { recursive: true, force: true });
});

function workflowsFile(title: string, enabled = true): string {
  return JSON.stringify({
    workflows: {
      rule: {
        title,
        enabled,
        schedule: { every: '5m' },
        execute: { steps: [{ '@expr/literal': 1 }] },
      },
    },
  });
}

/** Resolves once the store finished invalidating on a change. */
function invalidated(): Promise<void> {
  return new Promise<void>((resolve) => {
    const unsubscribe = store.subscribe(() => {
      unsubscribe();
      resolve();
    });
  });
}

/** The runtime host of every source. These tests list workflows and take no lease. */
const HOST = fixedWorkflowRuntimeHost(createMockDBEngine());

const BROKEN_WARNING =
  'Workflow definitions at "@frames/broken.workflows.json" could not be loaded';

describe('frameStoreWorkflowSource', () => {
  it('sees definitions edited, added, and removed at the next tick when no watcher runs', async () => {
    await open(new ManualWatcher(new Error('inotify limit reached')));
    const source = frameStoreWorkflowSource(store, HOST, {
      selection: 'all',
      instanceId: INSTANCE,
      logger: SILENT_LOGGER,
    });
    const path = join(root, '@frames/.local/wf.workflows.json');
    /** What a scheduler tick does before it lists workflows. */
    const tick = async () => {
      const notified = invalidated();
      await definitions.directory.refresh(lifetime.signal);
      await notified;
    };

    expect((await source.listWorkflows()).workflows).toEqual([]);

    await writeFile(path, workflowsFile('One'));
    // No refresh yet: the warm listing is served from the snapshot and the caches.
    expect((await source.listWorkflows()).workflows).toEqual([]);
    await tick();
    let listed = (await source.listWorkflows()).workflows;
    expect(
      listed.map((w) => [w.ref, w.resolved.definition.title, w.resolved.definition.enabled]),
    ).toEqual([[`@frames/.local/${INSTANCE}/.local/wf.workflows.json#rule`, 'One', true]]);

    // The off-switch case: an edit that disables a misbehaving workflow must
    // reach the next tick, not the next restart.
    await writeFile(path, workflowsFile('One', false));
    await tick();
    listed = (await source.listWorkflows()).workflows;
    expect(listed.map((w) => w.resolved.definition.enabled)).toEqual([false]);

    await unlink(path);
    await tick();
    expect((await source.listWorkflows()).workflows).toEqual([]);
  });

  it('refreshes on a watcher event and reads nothing on a tick without one', async () => {
    const watcher = new ManualWatcher(null);
    await open(watcher);
    const source = frameStoreWorkflowSource(store, HOST, {
      selection: 'all',
      instanceId: INSTANCE,
      logger: SILENT_LOGGER,
    });
    await writeFile(join(root, '@frames/.local/wf.workflows.json'), workflowsFile('One'));

    // The watcher has not fired, so a tick keeps the tree without reading the disk.
    const before = definitions.directory.tree;
    expect((await definitions.directory.refresh(lifetime.signal)).next).toBe(before);
    expect((await source.listWorkflows()).workflows).toEqual([]);

    const notified = invalidated();
    watcher.fire('@frames/.local/wf.workflows.json');
    await notified;
    expect(
      (await source.listWorkflows()).workflows.map((w) => w.resolved.definition.title),
    ).toEqual(['One']);

    // Workflow state sits under `.shared`, which the definitions scope excludes.
    const stable = definitions.directory.tree;
    watcher.fire('@frames/.shared/workflows/wf.workflows.json/rule/state.json');
    expect((await definitions.directory.refresh(lifetime.signal)).next).toBe(stable);
  });

  it('warns about invalid definitions while preserving valid siblings', async () => {
    const warnings: unknown[][] = [];
    const logger: Logger = {
      ...SILENT_LOGGER,
      warn: (...args: unknown[]) => {
        warnings.push(args);
      },
    };
    const error = new Error('invalid template');
    const source = frameStoreWorkflowSource(
      {
        listWorkflows: async () => ({
          entries: [
            {
              ref: '@frames/good.workflows.json#good',
              name: 'good',
              path: '@frames/good.workflows.json',
              definition: {
                title: 'Good',
                enabled: true,
                schedule: false,
                execute: { steps: [{ '@expr/literal': 1 }] },
              },
            },
          ],
          errors: new Map([['@frames/bad.workflows.json', [error]]]),
        }),
      } as unknown as FrameStore,
      HOST,
      { selection: 'all', instanceId: INSTANCE, logger },
    );

    const listing = await source.listWorkflows();
    expect(listing.workflows.map((entry) => entry.ref)).toEqual([
      '@frames/good.workflows.json#good',
    ]);
    expect(warnings).toEqual([
      [error, 'Workflow definitions at "@frames/bad.workflows.json" could not be loaded'],
    ]);
  });

  it.each([
    ['non_local', [['@frames/shared.workflows.json#rule', 'Shared']], [BROKEN_WARNING]],
    ['local', [[`@frames/.local/${INSTANCE}/svc/.local/mine.workflows.json#rule`, 'Mine']], []],
    [
      'all',
      [
        [`@frames/.local/${INSTANCE}/svc/.local/mine.workflows.json#rule`, 'Mine'],
        ['@frames/shared.workflows.json#rule', 'Shared'],
      ],
      [BROKEN_WARNING],
    ],
  ] as const)(
    'lists the %s workflows and warns when a selected file fails to load',
    async (selection, expected, expectedWarnings) => {
      // An unpublished shared file on disk runs under no selection.
      await writeFile(join(root, '@frames/draft.workflows.json'), workflowsFile('Draft'));
      await mkdir(join(root, '@frames/svc/.local'), { recursive: true });
      await writeFile(join(root, '@frames/svc/.local/mine.workflows.json'), workflowsFile('Mine'));
      await open(new ManualWatcher(null), selection, [
        withHash({
          path: '@frames/shared.workflows.json',
          contents: { string: workflowsFile('Shared') },
        }),
        withHash({ path: '@frames/broken.workflows.json', contents: { string: '{ broken' } }),
      ]);
      const warnings: unknown[] = [];
      const logger: Logger = {
        ...SILENT_LOGGER,
        warn: (...args: unknown[]) => {
          warnings.push(args[1]);
        },
      };
      const source = frameStoreWorkflowSource(store, HOST, {
        selection,
        instanceId: INSTANCE,
        logger,
      });

      expect(
        (await source.listWorkflows()).workflows.map((w) => [w.ref, w.resolved.definition.title]),
      ).toEqual(expected);
      expect(warnings).toEqual(expectedWarnings);
    },
  );
});

describe('frameStoreWorkflowSource validation', () => {
  it('validates local workflow files and reports no errors for published files', async () => {
    // A query whose SQL text is assembled from a context value fails validation.
    const interpolated = JSON.stringify({
      workflows: {
        rule: {
          title: 'Interpolated',
          enabled: true,
          schedule: { every: '5m' },
          execute: {
            steps: [{ '@expr/query': { from: 'spans', where: { '@expr/handlebars': '{{x}}' } } }],
          },
        },
      },
    });
    await mkdir(join(root, '@frames/svc/.local'), { recursive: true });
    await writeFile(join(root, '@frames/svc/.local/mine.workflows.json'), interpolated);
    await open(new ManualWatcher(null), 'all', [
      withHash({ path: '@frames/shared.workflows.json', contents: { string: interpolated } }),
    ]);
    const source = frameStoreWorkflowSource(store, HOST, {
      selection: 'all',
      instanceId: INSTANCE,
      logger: SILENT_LOGGER,
    });

    expect({
      shared: await source.validate('@frames/shared.workflows.json'),
      local: (await source.validate('@frames/svc/.local/mine.workflows.json')).length,
    }).toEqual({ shared: [], local: 1 });
  });
});

describe('frameStoreWorkflowSource schema validation', () => {
  it.each([
    ['non_local', [['@frames/shared.workflows.json#rule', 'Shared']], []],
    ['all', [], ['Workflow definitions at "@frames/shared.workflows.json" could not be loaded']],
  ] as const)(
    'with selection %s, lists a published workflow that fails the schema as %j',
    async (selection, expected, expectedWarnings) => {
      const invalid = JSON.stringify({
        workflows: {
          rule: {
            title: 'Shared',
            enabled: true,
            schedule: { every: '5m' },
            execute: { steps: [{ '@expr/literal': 1 }] },
            unknown_field: true,
          },
        },
      });
      await open(new ManualWatcher(null), selection, [
        withHash({ path: '@frames/shared.workflows.json', contents: { string: invalid } }),
      ]);
      const warnings: unknown[] = [];
      const logger: Logger = {
        ...SILENT_LOGGER,
        warn: (...args: unknown[]) => {
          warnings.push(args[1]);
        },
      };
      const source = frameStoreWorkflowSource(store, HOST, {
        selection,
        instanceId: INSTANCE,
        logger,
      });

      expect(
        (await source.listWorkflows()).workflows.map((w) => [w.ref, w.resolved.definition.title]),
      ).toEqual(expected);
      expect(warnings).toEqual(expectedWarnings);
    },
  );
});

describe('frameStoreWorkflowSource deleted workflows', () => {
  const LOCAL = `@frames/.local/${INSTANCE}/svc/.local/mine.workflows.json#rule`;
  const SHARED = '@frames/shared.workflows.json#rule';
  const position = (
    workflowRef: string,
    options: { deleted?: string; state?: boolean } = {},
  ): WorkflowPosition => ({
    workflowRef,
    revision: 'r',
    lastAttempted: '2026-10-14T10:00:00.000Z',
    updatedAtMs: 1,
    version: 1,
    state: options.state === false ? null : { created_at_ms: 1, content_hash: 'h', byte_length: 1 },
    continuing: false,
    deleted: options.deleted === undefined ? null : { revision: 'r2', title: options.deleted },
  });

  it.each([
    ['all', position(SHARED), null],
    ['all', position(SHARED, { deleted: 'Shared' }), 'Shared'],
    ['local', position(SHARED, { deleted: 'Shared' }), null],
    ['all', position(LOCAL), 'rule'],
    ['all', position(LOCAL, { state: false }), null],
    ['non_local', position(LOCAL), null],
    ['all', position('@frames/.local/other/svc/.local/mine.workflows.json#rule'), null],
  ] as const)(
    'with selection %s, reports %o as deleted under %s',
    async (selection, stored, title) => {
      const source = frameStoreWorkflowSource(
        {
          listWorkflows: async () => ({ entries: [], errors: new Map() }),
        } as unknown as FrameStore,
        HOST,
        { selection, instanceId: INSTANCE, logger: SILENT_LOGGER },
      );
      expect((await source.listWorkflows()).deleted(stored)).toBe(title);
    },
  );

  it('keeps a local workflow whose file failed to load', async () => {
    const source = frameStoreWorkflowSource(
      {
        listWorkflows: async () => ({
          entries: [],
          errors: new Map([['@frames/svc/.local/mine.workflows.json', [new Error('broken')]]]),
        }),
      } as unknown as FrameStore,
      HOST,
      { selection: 'all', instanceId: INSTANCE, logger: SILENT_LOGGER },
    );
    expect((await source.listWorkflows()).deleted(position(LOCAL))).toBeNull();
  });
});

describe('listServedWorkflows', () => {
  it('reports an unsupported head as an unavailable source and rethrows any other error', async () => {
    const served = { workflows: [], deleted: () => null };
    const unsupported = new UnsupportedSchemaVersionError('r1', 99, null);
    const outcomes = [
      await listServedWorkflows(async () => served)(),
      await listServedWorkflows(() => Promise.reject(unsupported))().catch(
        (error: unknown) => error,
      ),
      await listServedWorkflows(() => Promise.reject(new Error('unreachable')))().catch(
        (error: unknown) => error,
      ),
    ];
    expect(outcomes[0]).toBe(served);
    expect(WorkflowSourceUnavailableError.is(outcomes[1]) && outcomes[1]).toMatchObject({
      message: unsupported.message,
      cause: unsupported,
    });
    expect(outcomes[2]).toEqual(new Error('unreachable'));
  });
});
