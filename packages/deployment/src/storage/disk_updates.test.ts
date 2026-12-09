import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import type { PathChangeSource } from '@noemata/cwd/file_layer/changes';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { withHash } from '@noemata/cwd/file_system';
import type { FileEntry } from '@noemata/cwd/file_system';
import { DiskLayer } from '@noemata/cwd/host/disk_layer';
import { DiskRevisionTrees } from '@noemata/cwd/host/disk_revision_trees';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { DiskUpdates } from './disk_updates.ts';

const PAGE = '@frames/page.frame.json';
const ADDED = '@frames/added.frame.json';

/** A source of disk changes that emits the batches the test passes to `emit`. */
class FakeChanges implements PathChangeSource {
  private readonly listeners = new Set<(paths: readonly string[]) => void>();

  subscribe(listener: (paths: readonly string[]) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(paths: string[]): void {
    this.listeners.forEach((listener) => listener(paths));
  }
}

describe('DiskUpdates', () => {
  let root: string;
  let checkout: string;
  let lifetime: AbortController;
  let history: DeploymentHistory;
  let disk: DiskLayer;
  let updates: DiskUpdates | undefined;

  beforeEach(async () => {
    lifetime = new AbortController();
    root = await mkdtemp(join(tmpdir(), 'noemata-disk-updates-'));
    checkout = join(root, 'checkout');
    history = new DeploymentHistory({
      reads: 'serving',
      deployment: 'noemata',
      layers: createAreaLayers({
        coordinator: new LocalCoordinator({ directory: join(root, 'coordination') }),
        files: new HostWorkingDirectory({ cwd: join(root, 'deployment') }),
        areas: DEFAULT_FILE_STORE_AREAS,
      }),
      trees: new DiskRevisionTrees({ directory: join(root, 'trees') }),
      signal: lifetime.signal,
    });
    disk = new DiskLayer({
      cwd: checkout,
      changes: null,
      ignore: () => false,
      signal: lifetime.signal,
    });
    await mkdir(dirname(join(checkout, PAGE)), { recursive: true });
    await writeFile(join(checkout, PAGE), 'v1');
    await disk.settle(
      { published: await publish({ [PAGE]: 'v1' }), deleted: [], revision: { at: null } },
      lifetime.signal,
    );
  });
  afterEach(async () => {
    lifetime.abort();
    await updates?.settled();
    updates = undefined;
    await rm(root, { force: true, recursive: true });
  });

  async function publish(files: Record<string, string>): Promise<FileEntry[]> {
    const base = await history.snapshot(lifetime.signal);
    const content = new Map<string, FileEntry>(
      [...base.content.entries.values()].map(({ path, hash }) => [path, { path, hash }]),
    );
    for (const [path, text] of Object.entries(files)) {
      content.set(path, withHash({ path, contents: { string: text } }));
    }
    const plan = new DeploymentPlan({
      base,
      content: [...content.values()],
      author: { name: 'other', username: 'other' },
      message: 'Elsewhere',
      noemataVersion: null,
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    await history.publish(plan, lifetime.signal);
    return [...plan.tree()];
  }

  const read = (path: string) => readFile(join(checkout, path), 'utf8').catch(() => null);

  it('updates the disk at start, and again after a disk change when the head has changed', async () => {
    await publish({ [PAGE]: 'v2' });
    const changes = new FakeChanges();
    updates = new DiskUpdates({
      draft: disk,
      history,
      changes,
      schedule: { activeMs: 20, idleAfterMs: 60_000, maxMs: 60_000 },
      logger: SILENT_LOGGER,
      signal: lifetime.signal,
    });
    await vi.waitFor(async () => expect(await read(PAGE)).toBe('v2'));

    await publish({ [ADDED]: 'new' });
    changes.emit(['@frames/elsewhere.md']);
    await vi.waitFor(async () => expect(await read(ADDED)).toBe('new'));
  });

  it('reports each update after the tracked revision is recorded', async () => {
    await publish({ [PAGE]: 'v2' });
    const reported: { revision: string; tracked: string | null }[] = [];
    updates = new DiskUpdates({
      draft: disk,
      history,
      changes: null,
      schedule: { activeMs: 20, idleAfterMs: 60_000, maxMs: 60_000 },
      logger: SILENT_LOGGER,
      signal: lifetime.signal,
    });
    updates.onUpdated((revision) => {
      void disk.revision(lifetime.signal).then((tracked) => reported.push({ revision, tracked }));
    });
    const head = await history.headID(lifetime.signal);
    await vi.waitFor(() => expect(reported).toEqual([{ revision: head, tracked: head }]));
    // Nothing moved, so the next poll reports nothing.
    await updates.settled();
    expect(reported).toHaveLength(1);
  });
});
