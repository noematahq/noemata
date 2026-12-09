import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import {
  DeploymentNotInitializedError,
  UnsupportedSchemaVersionError,
} from '../../shared/deployment/deployment_errors.ts';
import { DeploymentHistory } from '../../shared/deployment/deployment_history.ts';
import { DeploymentPlan } from '../../shared/deployment/deployment_plan.ts';
import type { DeploymentRevision } from '../../shared/deployment/deployment_revision.ts';
import { DeploymentLayer } from '../../shared/file_layer/deployment_layer.ts';
import { ALL_FILES, type DraftFileLayer } from '../../shared/file_layer/file_layer.ts';
import { serializeListing } from '../../shared/file_layer/testing/serialize_listing.ts';
import type { File } from '../../shared/file_system/file.ts';
import { withHash } from '../../shared/file_system/file_hash.ts';
import { FileNotFoundError } from '../../shared/file_system/file_errors.ts';
import { DiskRevisionTrees } from '../deployment/disk_revision_trees.ts';
import { createAreaLayers } from '../../shared/file_store/area_layers.ts';
import { DEFAULT_FILE_STORE_AREAS } from '../../shared/file_store/file_store_areas.ts';
import { HostWorkingDirectory } from '../working_directory/host_working_directory.ts';
import { SERVED_SCHEMA_VERSIONS } from '../../shared/deployment/deployment_schema_version.ts';

const file = (path: string, string: string) => withHash({ path, contents: { string } });

describe('DeploymentLayer on disk trees', () => {
  let root: string;
  let lifetime: AbortController;
  let coordinator: LocalCoordinator;
  let files: HostWorkingDirectory;
  let trees: DiskRevisionTrees;
  let history: DeploymentHistory;

  beforeEach(async () => {
    lifetime = new AbortController();
    root = await mkdtemp(join(tmpdir(), 'noemata-deployment-layer-'));
    coordinator = new LocalCoordinator({ directory: join(root, 'coordination') });
    files = new HostWorkingDirectory({ cwd: join(root, 'workspace') });
    trees = new DiskRevisionTrees({ directory: join(root, 'trees') });
    history = new DeploymentHistory({
      reads: 'serving',
      deployment: 'noemata',
      layers: createAreaLayers({ coordinator, files, areas: DEFAULT_FILE_STORE_AREAS }),
      trees,
      signal: lifetime.signal,
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    lifetime.abort();
    await rm(root, { force: true, recursive: true });
  });

  async function publish(
    content: File[],
    schemaVersion = SERVED_SCHEMA_VERSIONS.newest,
  ): Promise<DeploymentRevision> {
    const plan = new DeploymentPlan({
      base: await history.snapshot(lifetime.signal),
      content,
      author: { name: 'Jane' },
      message: 'Publish',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: schemaVersion },
    });
    return history.publish(plan, lifetime.signal);
  }

  it('refuses to list a deployment that has no revision', async () => {
    const layer = new DeploymentLayer({ history, revision: 'latest' });
    await expect(layer.list(ALL_FILES, null, lifetime.signal)).rejects.toSatisfy(
      DeploymentNotInitializedError.is,
    );
  });

  it('follows the head, and answers unchanged after reading only the head', async () => {
    const layer = new DeploymentLayer({ history, revision: 'latest' });
    const page = file('pages/index.page.json', 'one');
    const query = file('queries/errors.sql', 'SELECT 1');
    const first = await publish([page, query]);
    const scoped = await layer.list({ patterns: ['pages/**'], exclude: [] }, null, lifetime.signal);
    expect(serializeListing(scoped)).toEqual({ [page.path]: page.hash });
    expect(scoped).toMatchObject({ token: first.id });

    const readValues = vi.spyOn(coordinator, 'readValues');
    const revision = vi.spyOn(history, 'revision');
    expect(await layer.list(ALL_FILES, first.id, lifetime.signal)).toBe('unchanged');
    expect(readValues).toHaveBeenCalledOnce();
    expect(revision).not.toHaveBeenCalled();

    const edited = file(page.path, 'two');
    const second = await publish([edited]);
    const listing = await layer.list(ALL_FILES, first.id, lifetime.signal);
    expect(serializeListing(listing)).toEqual({ [page.path]: edited.hash });
    expect(listing).toMatchObject({ token: second.id });
  });

  it('reads a pinned revision without reading the head', async () => {
    const page = file('pages/index.page.json', 'one');
    const first = await publish([page]);
    await publish([file(page.path, 'two')]);
    const readValues = vi.spyOn(coordinator, 'readValues');
    const layer = new DeploymentLayer({ history, revision: { pinned: { id: first.id } } });
    expect(serializeListing(await layer.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [page.path]: page.hash,
    });
    // Listing a pinned layer with its own id as the token reads nothing from the history.
    const revision = vi.spyOn(history, 'revision');
    expect(await layer.list(ALL_FILES, first.id, lifetime.signal)).toBe('unchanged');
    expect(revision).not.toHaveBeenCalled();
    expect(await layer.read([page], lifetime.signal)).toEqual([{ file: page }]);
    expect(readValues).not.toHaveBeenCalled();
  });

  it('serves the revision a draft is materialized at, and the head while it is materialized at none', async () => {
    const page = file('pages/index.page.json', 'one');
    const first = await publish([page]);
    const second = await publish([file(page.path, 'two')]);
    let tracked: string | null = null;
    const draft = {
      revision: async () => tracked,
    } as unknown as DraftFileLayer;
    const layer = new DeploymentLayer({ history, revision: { tracked: draft } });
    expect(await layer.revisionID(lifetime.signal)).toBe(second.id);
    tracked = first.id;
    expect(await layer.revisionID(lifetime.signal)).toBe(first.id);
    expect(serializeListing(await layer.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [page.path]: page.hash,
    });
    expect(await layer.list(ALL_FILES, first.id, lifetime.signal)).toBe('unchanged');
  });

  it('refuses a tracked revision at a schema version this build does not serve, as a pinned one', async () => {
    const page = file('pages/index.page.json', 'one');
    await publish([page]);
    const unsupported = await publish([file(page.path, 'two')], SERVED_SCHEMA_VERSIONS.oldest - 1);
    const draft = { revision: async () => unsupported.id } as unknown as DraftFileLayer;
    const layers = [
      new DeploymentLayer({ history, revision: { tracked: draft } }),
      new DeploymentLayer({ history, revision: { pinned: { id: unsupported.id } } }),
    ];
    for (const layer of layers) {
      await expect(layer.list(ALL_FILES, null, lifetime.signal)).rejects.toSatisfy(
        UnsupportedSchemaVersionError.is,
      );
    }
  });

  it('reads the contents of a superseded revision under latest', async () => {
    const page = file('pages/index.page.json', 'one');
    await publish([page]);
    const edited = file(page.path, 'two');
    await publish([edited]);
    const layer = new DeploymentLayer({ history, revision: 'latest' });
    const results = await layer.read(
      [edited, page, { path: 'absent.json', hash: 'abc' }],
      lifetime.signal,
    );
    expect(results.slice(0, 2)).toEqual([{ file: edited }, { file: page }]);
    expect('error' in results[2]! && FileNotFoundError.is(results[2].error)).toBe(true);
  });

  it('reads a revision file and lists a revision tree once for every reader of the history', async () => {
    const page = file('pages/index.page.json', 'one');
    const query = file('queries/errors.sql', 'SELECT 1');
    const { id } = await publish([page, query]);
    // The revision file is read through a bulk read; a listing of the revisions directory does not read it.
    const read = vi.spyOn(files, 'bulk');
    const list = vi.spyOn(trees, 'list');
    const [snapshot, pages, queries] = await Promise.all([
      history.snapshotAt(id, lifetime.signal),
      new DeploymentLayer({ history, revision: { pinned: { id } } }).list(
        { patterns: ['pages/**'], exclude: [] },
        null,
        lifetime.signal,
      ),
      new DeploymentLayer({ history, revision: { pinned: { id } } }).list(
        { patterns: ['queries/**'], exclude: [] },
        null,
        lifetime.signal,
      ),
    ]);
    expect({
      snapshot: [...snapshot.content.entries.keys()].sort(),
      pages: serializeListing(pages),
      queries: serializeListing(queries),
      reads: read.mock.calls.length,
      listings: list.mock.calls.map(([listed, scope]) => [listed, scope]),
    }).toEqual({
      snapshot: [page.path, query.path],
      pages: { [page.path]: page.hash },
      queries: { [query.path]: query.hash },
      reads: 1,
      listings: [[id, ALL_FILES]],
    });
  });

  it('shares a read of an entry with the reads in flight', async () => {
    const page = file('pages/index.page.json', 'one');
    const query = file('queries/errors.sql', 'SELECT 1');
    await publish([page, query]);
    const read = vi.spyOn(trees, 'read');
    const [first, second] = await Promise.all([
      history.read([page], lifetime.signal),
      history.read([page, query], lifetime.signal),
    ]);
    expect({
      first,
      second,
      reads: read.mock.calls.map(([entries]) => entries.map(({ path }) => path)),
    }).toEqual({
      first: [{ file: page }],
      second: [{ file: page }, { file: query }],
      reads: [[page.path], [query.path]],
    });
  });
});
