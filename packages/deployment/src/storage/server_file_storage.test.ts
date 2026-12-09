import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { deploymentSettingsFile, type DeploymentSettings } from '@noemata/cwd/deployment/settings';
import { textContents } from '@noemata/cwd/file_system';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { DiskRevisionTrees } from '@noemata/cwd/host/disk_revision_trees';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import { FRAME_STORE_SCOPE } from '@noemata/frames/shared/store/frame_store_scope.ts';
import { TEST_VIEW_DIALECT } from '@noemata/frames/shared/testing/test_view_dialect.ts';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { WatcherPool } from '../watchers/watcher_pool.ts';
import { DISK_REVISION_TREES_DIR } from './open_deployment.ts';
import { createAPIRequestFileLayers } from './server_file_storage.ts';

/** The settings file on disk differs from the settings recorded in the deployment head. */
const DISK_SETTINGS: DeploymentSettings = {
  db: { clickhouse: { cluster: 'disk' } },
  collect: { schema: { owner: 'collector' } },
  integrations: { clickhouse: { compatibility: '26.8' } },
};
const HEAD_SETTINGS: DeploymentSettings = {
  db: { clickhouse: { cluster: 'head' } },
  collect: { schema: { owner: 'noemata' } },
  integrations: { clickhouse: { compatibility: '26.6' } },
};

let root: string;
let lifetime: AbortController;

beforeEach(async () => {
  lifetime = new AbortController();
  root = await mkdtemp(join(tmpdir(), 'request-layers-'));
});

afterEach(async () => {
  lifetime.abort();
  await rm(root, { recursive: true, force: true });
});

describe('createAPIRequestFileLayers', () => {
  it("serves the settings file of a draft on disk in place of the head revision's", async () => {
    const { signal } = lifetime;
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
      signal,
    });
    await history.publish(
      new DeploymentPlan({
        base: await history.snapshot(signal),
        content: [deploymentSettingsFile(HEAD_SETTINGS)],
        author: { name: 'test' },
        message: 'Initial revision',
        noemataVersion: '0.0.0-test',
        schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
      }),
      signal,
    );
    await mkdir(join(root, '@frames'), { recursive: true });
    await writeFile(join(root, '@frames/index.frame.json'), '{ "title": "Home" }\n');
    const settingsFile = deploymentSettingsFile(DISK_SETTINGS);
    await writeFile(join(root, settingsFile.path), textContents(settingsFile.contents));
    const watchers = new WatcherPool();
    try {
      const { layers } = await createAPIRequestFileLayers({
        projectDir: root,
        watcherPool: watchers,
        logger: SILENT_LOGGER,
        signal,
      }).layersFor(
        { local: {} },
        {
          revision: 'latest',
          deployment: 'noemata',
          areas: DEFAULT_FILE_STORE_AREAS,
          username: 'tester',
          coordinator,
          openFileStore: async () => {
            throw new Error('fs.local opens no file store');
          },
          signal,
        },
      );
      const directory = new LayeredWorkingDirectory({
        layers,
        scope: FRAME_STORE_SCOPE,
        contents: null,
        onRefreshError: (error) => {
          throw error;
        },
        signal,
      });
      await directory.refresh(signal);
      const store = new FrameStore(directory.select(FRAME_STORE_SCOPE), {
        dialect: TEST_VIEW_DIALECT,
        planner: null,
        credentials: null,
      });
      try {
        expect({
          layers: layers.map((layer) => layer.id),
          settings: await store.deploymentSettings(),
        }).toEqual({ layers: ['disk', 'deployment'], settings: DISK_SETTINGS });
      } finally {
        store.dispose();
      }
    } finally {
      await watchers.dispose();
    }
  });
});
