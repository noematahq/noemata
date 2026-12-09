import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import type {
  DeploymentRevision,
  DeploymentRevisionSelector,
} from '@noemata/cwd/deployment/revision';
import { ALL_FILES } from '@noemata/cwd/file_layer';
import { DeploymentLayer } from '@noemata/cwd/file_layer/deployment';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { withHash } from '@noemata/cwd/file_system';
import { DiskRevisionTrees } from '@noemata/cwd/host/disk_revision_trees';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import type { LayerListRequest } from '@noemata/specs/api/working_directory/working_directory_specs.ts';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import type { Tree, TreeEntry } from '@noemata/cwd/file_layer/tree';
import { HTTPFileLayer } from '@noemata/cwd-api-client/http_file_layer.ts';
import { RevisionPin } from '@noemata/cwd-api-client/revision_pin.ts';
import type { RevisionTreeCache } from '@noemata/cwd-api-client/revision_tree_cache.ts';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { describeLayers, listLayer } from './file_layer_routes.ts';

const PAGE = '@frames/page.frame.json';

/** A tree cache that stores nothing, so every listing is requested from the server. */
const NO_TREES: RevisionTreeCache = { getTree: async () => null, putTree: async () => {} };

describe('the deployment layer over HTTP with a revision pin', () => {
  let root: string;
  let lifetime: AbortController;
  let history: DeploymentHistory;

  beforeEach(async () => {
    lifetime = new AbortController();
    root = await mkdtemp(join(tmpdir(), 'noemata-http-pin-'));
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
  });
  afterEach(async () => {
    lifetime.abort();
    await rm(root, { force: true, recursive: true });
  });

  async function publish(text: string): Promise<DeploymentRevision> {
    const plan = new DeploymentPlan({
      base: await history.snapshot(lifetime.signal),
      content: [withHash({ path: PAGE, contents: { string: text } })],
      author: { name: 'jane', username: 'jane' },
      message: 'Publish',
      noemataVersion: null,
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    return history.publish(plan, lifetime.signal);
  }

  it('pins the revision of its first listing, does not request that revision again, and lists the revision of a moved pin', async () => {
    const first = await publish('one');
    const sent: DeploymentRevisionSelector[] = [];
    // The server builds the deployment layer of each request at the revision
    // the request selects.
    const post = async (_path: string, options: { json: unknown; signal: AbortSignal }) => {
      const body = options.json as LayerListRequest;
      sent.push(body.revision);
      const layer = new DeploymentLayer({ history, revision: body.revision });
      return { data: await listLayer({ layers: [layer] }, body, options.signal) };
    };
    const pin = new RevisionPin(() => {});
    const layer = new HTTPFileLayer({
      client: { post } as unknown as APIClient,
      id: 'deployment',
      serves: ALL_FILES,
      changes: () => () => {},
      pin,
      pinnable: true,
      trees: NO_TREES,
    });

    expect(await layer.list(ALL_FILES, null, lifetime.signal)).toMatchObject({ token: first.id });
    expect(await layer.list(ALL_FILES, first.id, lifetime.signal)).toBe('unchanged');

    const second = await publish('two');
    pin.move(second.id);
    const headID = vi.spyOn(history, 'headID');
    expect(await layer.list(ALL_FILES, first.id, lifetime.signal)).toMatchObject({
      token: second.id,
    });
    expect(headID).not.toHaveBeenCalled();
    expect(sent).toEqual(['latest', { pinned: { id: second.id } }]);
  });

  it('describes the deployment layer with the ID of the head revision', async () => {
    const first = await publish('one');
    const layers = [new DeploymentLayer({ history, revision: 'latest' })];
    expect(
      describeLayers({ layers }, await history.headID(lifetime.signal)).map(({ id, revision }) => ({
        id,
        revision,
      })),
    ).toEqual([{ id: 'deployment', revision: first.id }]);
  });

  it('lists a pinned revision from the cache without a request after the revision was listed once', async () => {
    const first = await publish('one');
    const trees = new Map<string, Tree<TreeEntry>>();
    const cache: RevisionTreeCache = {
      getTree: async (revision) => trees.get(revision) ?? null,
      putTree: async (revision, _scope, tree) => {
        trees.set(revision, tree);
      },
    };
    const post = vi.fn(async (_path: string, options: { json: unknown; signal: AbortSignal }) => {
      const body = options.json as LayerListRequest;
      const layer = new DeploymentLayer({ history, revision: body.revision });
      return { data: await listLayer({ layers: [layer] }, body, options.signal) };
    });
    const open = (pin: RevisionPin) =>
      new HTTPFileLayer({
        client: { post } as unknown as APIClient,
        id: 'deployment',
        serves: ALL_FILES,
        changes: () => () => {},
        pin,
        pinnable: true,
        trees: cache,
      });
    const listed = await open(new RevisionPin(() => {})).list(ALL_FILES, null, lifetime.signal);
    // A page that opens later pins the head before its first listing.
    const pin = new RevisionPin(() => {});
    pin.move(first.id);
    expect(await open(pin).list(ALL_FILES, null, lifetime.signal)).toEqual(listed);
    expect(post).toHaveBeenCalledOnce();
  });
});
