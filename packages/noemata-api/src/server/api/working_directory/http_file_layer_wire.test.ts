import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_FILES, DRAFT_FILES, DRAFT_WRITES, type FileLayer } from '@noemata/cwd/file_layer';
import { MemoryLayer } from '@noemata/cwd/file_layer/memory';
import { serializeListing } from '@noemata/cwd/file_layer/testing/serialize_listing';
import { FileNotFoundError, StaleContentError, withHash } from '@noemata/cwd/file_system';
import { DiskLayer } from '@noemata/cwd/host/disk_layer';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import type {
  LayerListRequest,
  LayerReadRequest,
  MutateRequest,
} from '@noemata/specs/api/working_directory/working_directory_specs.ts';
import { HTTPFileLayer, HTTPWritableFileLayer } from '@noemata/cwd-api-client/http_file_layer.ts';
import { RevisionPin } from '@noemata/cwd-api-client/revision_pin.ts';
import type { RevisionTreeCache } from '@noemata/cwd-api-client/revision_tree_cache.ts';
import type { APIRequestFileLayers } from '@noemata/deployment/storage/server_file_storage.ts';
import { describeLayers, listLayer, mutateLayers, readLayer } from './file_layer_routes.ts';

/**
 * `HTTPFileLayer` against the real route bodies, with every request and
 * response passed through JSON, so the client and the server are pinned to one
 * wire format.
 */

const file = (path: string, string: string) => withHash({ path, contents: { string } });
const PAGE = file('@frames/index.page.json', 'published page');
const QUERY = file('@frames/errors.sql', 'SELECT 1');

/** A tree cache that stores nothing, so every listing is requested from the server. */
const NO_TREES: RevisionTreeCache = { getTree: async () => null, putTree: async () => {} };

function overTheWire<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('HTTPFileLayer over the file-layer routes', () => {
  let root: string;
  let lifetime: AbortController;
  let server: Pick<APIRequestFileLayers, 'layers'>;
  let changed: () => void;
  let layers: HTTPFileLayer[];
  let draft: DiskLayer;

  beforeEach(async () => {
    lifetime = new AbortController();
    root = await mkdtemp(join(tmpdir(), 'noemata-http-layers-'));
    draft = new DiskLayer({
      cwd: root,
      changes: null,
      ignore: () => false,
      signal: lifetime.signal,
    });
    const memory = new MemoryLayer({ id: 'published', files: [PAGE, QUERY] });
    const published: FileLayer = {
      id: memory.id,
      serves: memory.serves,
      list: (scope, known, signal) => memory.list(scope, known, signal),
      read: (entries, signal) => memory.read(entries, signal),
    };
    server = { layers: [draft, published] };
    const post = async (path: string, options: { json: unknown; signal: AbortSignal }) => {
      const body = overTheWire(options.json);
      const data =
        path === '/internal/working_directory/layers/list'
          ? await listLayer(server, body as LayerListRequest, options.signal)
          : path === '/internal/working_directory/layers/read'
            ? await readLayer(server, body as LayerReadRequest, options.signal)
            : await mutateLayers(server, body as MutateRequest, lifetime.signal);
      return { data: overTheWire(data) };
    };
    const client = { post } as unknown as APIClient;
    const listeners = new Set<() => void>();
    changed = () => listeners.forEach((listener) => listener());
    const pin = new RevisionPin(() => {});
    layers = describeLayers(server, null).map(({ id, serves, writes, revision }) => {
      const options = {
        client,
        id,
        serves,
        changes: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        pin,
        pinnable: revision !== null,
        trees: NO_TREES,
      };
      return writes === null
        ? new HTTPFileLayer(options)
        : new HTTPWritableFileLayer({ ...options, writes });
    });
  });
  afterEach(async () => {
    lifetime.abort();
    await rm(root, { force: true, recursive: true });
  });

  it('describes the layers with the paths each accepts, and polls the layer without a watcher', () => {
    expect(describeLayers(server, null)).toEqual([
      { id: 'disk', serves: DRAFT_FILES, writes: DRAFT_WRITES, poll: false, revision: null },
      { id: 'published', serves: DRAFT_FILES, writes: null, poll: true, revision: null },
    ]);
  });

  it('lists entries and tombstones, and answers unchanged for a known token', async () => {
    const [disk, published] = layers;
    await draft.apply([{ delete: { path: QUERY.path } }], lifetime.signal);
    const listing = await disk!.list(ALL_FILES, null, lifetime.signal);
    expect(serializeListing(listing)).toEqual({ [QUERY.path]: 'deleted' });
    if (listing === 'unchanged') {
      throw new Error('expected a listing');
    }
    expect(await disk!.list(ALL_FILES, listing.token, lifetime.signal)).toBe('unchanged');
    expect(
      serializeListing(
        await published!.list({ patterns: ['**/*.sql'], exclude: [] }, null, lifetime.signal),
      ),
    ).toEqual({ [QUERY.path]: QUERY.hash });
  });

  it('reads contents and decodes a per-entry error', async () => {
    const results = await layers[1]!.read(
      [PAGE, { path: 'absent.json', hash: 'abc' }],
      lifetime.signal,
    );
    expect(results[0]).toEqual({ file: PAGE });
    expect('error' in results[1]! && FileNotFoundError.is(results[1].error)).toBe(true);
    expect(await layers[1]!.read([{ path: PAGE.path, hash: null }], lifetime.signal)).toEqual([
      { file: PAGE },
    ]);
  });

  it('reads no path outside the serves scope of a layer', async () => {
    await mkdir(join(root, '.shared', 'workflows'), { recursive: true });
    await Promise.all([
      writeFile(join(root, '.env'), 'NOEMATA_ENCRYPTION_SERVER_KEY=secret'),
      writeFile(join(root, '.shared', 'workflows', 'state.json'), '{}'),
    ]);
    const response = overTheWire(
      await readLayer(
        server,
        {
          layer: 'disk',
          entries: ['.env', '.ENV', '.shared/workflows/state.json'].map((path) => ({
            path,
            hash: null,
          })),
          revision: 'latest',
        },
        lifetime.signal,
      ),
    );
    expect(
      response.results.map((result) => ('error' in result ? result.error.name : 'file')),
    ).toEqual(['FileNotFoundError', 'UnservedPathError', 'FileNotFoundError']);
  });

  it('checks conditions on the server against every layer', async () => {
    const directory = new LayeredWorkingDirectory({
      layers,
      scope: ALL_FILES,
      contents: null,
      onRefreshError: (error) => {
        throw error;
      },
      signal: lifetime.signal,
    });
    await directory.refresh(lifetime.signal);
    const edited = file(PAGE.path, 'edited page');
    // The published hash is in the lower layer; the draft on disk holds nothing yet.
    expect(
      await directory.mutate(
        [{ write: { ...edited, condition: { ifMatch: PAGE.hash } } }],
        lifetime.signal,
      ),
    ).toEqual([{ success: {} }]);
    const tree = directory.tree;
    expect(tree.entries.get(PAGE.path)).toEqual({
      path: PAGE.path,
      hash: edited.hash,
      layer: 'disk',
    });
    expect(await readFile(join(root, PAGE.path), 'utf8')).toBe('edited page');
    expect(
      await directory.select(ALL_FILES).read([PAGE.path, QUERY.path], lifetime.signal),
    ).toEqual([edited, QUERY]);

    const [stale, added] = await directory.mutate(
      [
        { write: { ...file(PAGE.path, 'late'), condition: { ifMatch: PAGE.hash } } },
        { write: { ...file('@frames/new.json', '{}'), condition: { always: {} } } },
      ],
      lifetime.signal,
    );
    expect(
      stale !== undefined &&
        'error' in stale &&
        StaleContentError.is(stale.error) && [stale.error.expectedHash, stale.error.actualHash],
    ).toEqual([PAGE.hash, edited.hash]);
    // Each mutation is reported on its own, so the unconditional write landed.
    expect(added).toEqual({ success: {} });
    expect(directory.tree.entries.get('@frames/new.json')?.layer).toBe('disk');
  });

  it('refreshes the working directory when the server announces a change', async () => {
    const directory = new LayeredWorkingDirectory({
      layers,
      scope: ALL_FILES,
      contents: null,
      onRefreshError: (error) => {
        throw error;
      },
      signal: lifetime.signal,
    });
    await directory.refresh(lifetime.signal);
    const watched = vi.fn();
    directory.select(ALL_FILES).subscribe(watched);
    await draft.apply([{ write: file('@frames/added.json', '{}') }], lifetime.signal);
    expect(directory.tree.entries.has('@frames/added.json')).toBe(false);
    changed();
    await vi.waitFor(() => expect(watched).toHaveBeenCalledOnce());
    expect(directory.tree.entries.get('@frames/added.json')?.layer).toBe('disk');
  });
});
