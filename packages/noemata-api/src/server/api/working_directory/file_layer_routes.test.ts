import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ACCESS_DENIED,
  ClickHouseServerError,
} from '@noemata/clickhouse/shared/clickhouse_errors.ts';
import { MemoryLayer } from '@noemata/cwd/file_layer/memory';
import { withHash } from '@noemata/cwd/file_system';
import { DiskLayer } from '@noemata/cwd/host/disk_layer';
import { toResponseError } from '../to_response_error.ts';
import { listLayer, mutateLayers, readLayer } from './file_layer_routes.ts';

describe('readLayer', () => {
  const denied = new ClickHouseServerError({
    code: ACCESS_DENIED,
    type: 'ACCESS_DENIED',
    message:
      "reader: Not enough privileges. To execute this query, it's necessary to have the grant SELECT ON noemata.noemata_file_blobs. ",
  });

  it('answers 403 when ClickHouse refuses every entry, and reports each entry when some were read', async () => {
    const readme = withHash({ path: '@frames/readme.md', contents: { string: '# Readme' } });
    const layer = new MemoryLayer({ id: 'draft', files: [readme] });
    vi.spyOn(layer, 'read').mockImplementation(async (entries) =>
      entries.map((entry) => (entry.path === readme.path ? { file: readme } : { error: denied })),
    );
    const read = (paths: string[]) =>
      readLayer(
        { layers: [layer] },
        {
          layer: layer.id,
          entries: paths.map((path) => ({ path, hash: null })),
          revision: 'latest',
        },
        new AbortController().signal,
      );

    const refused = await read(['@frames/notes.md']).catch((error: unknown) => error);
    const partial = await read([readme.path, '@frames/notes.md']);
    expect({
      refused: toResponseError(refused).statusCode,
      partial: partial.results.map((result) =>
        'error' in result ? result.error.message : result.file.path,
      ),
    }).toEqual({
      refused: 403,
      partial: [
        readme.path,
        "reader: Not enough privileges. To execute this query, it's necessary to have the grant SELECT ON noemata.noemata_file_blobs. ",
      ],
    });
  });
});

describe('mutateLayers', () => {
  it('ends the subscription of its directory on a watchable draft when the call returns', async () => {
    const draft = new MemoryLayer({ id: 'draft', files: [] });
    const watch = draft.watch.bind(draft);
    const subscriptions = { opened: 0, open: 0 };
    vi.spyOn(draft, 'watch').mockImplementation((listener) => {
      subscriptions.opened += 1;
      subscriptions.open += 1;
      const unsubscribe = watch(listener);
      return () => {
        subscriptions.open -= 1;
        unsubscribe();
      };
    });
    const written = withHash({ path: '@frames/index.page.json', contents: { string: '{}' } });
    const lifetime = new AbortController();
    const response = await mutateLayers(
      { layers: [draft] },
      {
        revision: 'latest',
        mutations: [
          {
            write: {
              path: written.path,
              contents: { string: '{}' },
              condition: { always: {} },
              hash: written.hash,
            },
          },
        ],
      },
      lifetime.signal,
    );
    expect({ response, subscriptions, aborted: lifetime.signal.aborted }).toEqual({
      response: { results: [{ success: {} }] },
      subscriptions: { opened: 1, open: 0 },
      aborted: false,
    });
  });

  it('answers a bulk write that ClickHouse refused with 403 and the grant each insert lacks', async () => {
    const draft = new MemoryLayer({ id: 'draft', files: [] });
    const denied = (table: string, columns: string) =>
      new ClickHouseServerError({
        code: ACCESS_DENIED,
        type: 'ACCESS_DENIED',
        message: `reader: Not enough privileges. To execute this query, it's necessary to have the grant INSERT(${columns}) ON noemata.${table}. `,
      });
    // A write and its base are two inserts, one per table, and each insert fails.
    vi.spyOn(draft, 'apply').mockRejectedValue(
      new AggregateError(
        [denied('noemata_file_blobs', 'hash, contents'), denied('noemata_file_versions', 'path')],
        '2 operations failed in bulk',
      ),
    );
    const written = withHash({ path: '@frames/index.page.json', contents: { string: '{}' } });
    const refused = await mutateLayers(
      { layers: [draft] },
      {
        revision: 'latest',
        mutations: [
          {
            write: {
              path: written.path,
              contents: { string: '{}' },
              condition: { always: {} },
              hash: written.hash,
            },
          },
        ],
      },
      new AbortController().signal,
    ).catch((error: unknown) => error);
    const { statusCode, message } = toResponseError(refused);
    expect({ statusCode, message }).toEqual({
      statusCode: 403,
      message: [
        '2 errors:',
        "  - reader: Not enough privileges. To execute this query, it's necessary to have the grant INSERT(hash, contents) ON noemata.noemata_file_blobs.",
        "  - reader: Not enough privileges. To execute this query, it's necessary to have the grant INSERT(path) ON noemata.noemata_file_versions.",
      ].join('\n'),
    });
  });
});

describe('the project config of a disk draft', () => {
  it('is neither listed, read nor written', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'noemata-project-config-'));
    const lifetime = new AbortController();
    t.onTestFinished(async () => {
      lifetime.abort();
      await rm(root, { recursive: true, force: true });
    });
    await mkdir(join(root, 'config/server'), { recursive: true });
    await mkdir(join(root, '@frames'), { recursive: true });
    await Promise.all([
      writeFile(join(root, 'noemata.json'), '{"fs":{"local":{}}}'),
      writeFile(join(root, 'config/server/server.overrides.yml'), 'api: {}\n'),
      writeFile(join(root, '@frames/notes.md'), '# Notes\n'),
    ]);
    const draft = new DiskLayer({
      cwd: root,
      changes: null,
      ignore: () => false,
      signal: lifetime.signal,
    });
    const server = { layers: [draft] };
    const { signal } = lifetime;
    const listing = await listLayer(
      server,
      {
        layer: draft.id,
        scope: { patterns: ['**'], exclude: [] },
        known: null,
        revision: 'latest',
      },
      signal,
    );
    const read = await readLayer(
      server,
      {
        layer: draft.id,
        entries: [
          { path: 'noemata.json', hash: null },
          { path: 'config/server/server.overrides.yml', hash: null },
        ],
        revision: 'latest',
      },
      signal,
    );
    const written = await mutateLayers(
      server,
      {
        revision: 'latest',
        mutations: [
          {
            write: {
              path: 'noemata.json',
              contents: { string: '{}' },
              condition: { always: {} },
              hash: withHash({ path: 'noemata.json', contents: { string: '{}' } }).hash,
            },
          },
        ],
      },
      signal,
    );
    expect({
      listed: 'tree' in listing.listing && listing.listing.tree.entries.map(({ path }) => path),
      read: read.results.map((result) => ('error' in result ? result.error.name : 'file')),
      written: written.results.map((result) => ('error' in result ? result.error.name : 'ok')),
      onDisk: await readFile(join(root, 'noemata.json'), 'utf8'),
    }).toEqual({
      listed: ['@frames/notes.md'],
      read: ['FileNotFoundError', 'FileNotFoundError'],
      written: ['UnwritablePathError'],
      onDisk: '{"fs":{"local":{}}}',
    });
  });
});
