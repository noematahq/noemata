import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { DEFAULT_FILE_STORE_AREAS, areaForPath } from '@noemata/cwd/file_store/areas';
import { withHash } from '@noemata/cwd/file_system';
import { NOT_DELETED } from '@noemata/cwd/file_store';
import { createTestClient } from '../../shared/testing/test_client.ts';
import { uniqueTestPrefix } from '../../shared/testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import { ClickHouseFileStoreClient } from './create_clickhouse_file_store_client.ts';

/** The lifetime of the test process; nothing aborts it. */
const signal = new AbortController().signal;

let client: ClickHouseClientLike;
beforeAll(() => {
  client = createTestClient();
});

it('keeps the resolved revision when a path changes before its blob is fetched', async (t) => {
  const prefix = uniqueTestPrefix('pinned_read');
  t.onTestFinished(async () => {
    await Promise.all(
      ['versions', 'blobs'].map((suffix) =>
        client.command({ query: `DROP TABLE IF EXISTS ${prefix}_file_${suffix}` }),
      ),
    );
  });
  const store = new ClickHouseFileStoreClient({
    client,
    prefix,
    database: 'default',
    username: 'tester',
    coordination: null,
    encryption: null,
    areas: DEFAULT_FILE_STORE_AREAS,
  });
  await store.ensureSchema();
  const original = withHash({ path: 'frame.json', contents: { string: 'original' } });
  const replacement = withHash({ path: original.path, contents: { string: 'replacement' } });
  const write = (file: typeof original) =>
    store.write(
      {
        ...file,
        namespace: 'repository',
        version: '0',
        condition: { always: {} },
      },
      signal,
    );
  await write(original);
  const runQuery = client.query.bind(client);
  let replaced = false;
  const query = vi.spyOn(client, 'query').mockImplementation(async (options) => {
    if (options.query.includes('WHERE hash IN') && !replaced) {
      replaced = true;
      await write(replacement);
    }
    return runQuery(options);
  });
  try {
    const reads = await store.bulk(
      [
        { read: { path: original.path, namespace: 'repository', version: '0' } },
        { read: { path: original.path, namespace: 'repository', version: '0' } },
        { read: { path: 'missing.json', namespace: 'repository', version: '0' } },
      ],
      false,
      signal,
    );
    expect(replaced).toBe(true);
    expect(reads.slice(0, 2).map((result) => 'success' in result && result.success)).toEqual([
      { read: expect.objectContaining(original) },
      { read: expect.objectContaining(original) },
    ]);
    expect(reads[2]).toHaveProperty('error');
    expect(
      (await store.read({ path: original.path, namespace: 'repository', version: '0' }, signal))
        .contents,
    ).toEqual(replacement.contents);
  } finally {
    query.mockRestore();
  }
});
afterAll(async () => {
  await client.close();
});

it('creates the area-first layout and reads classified files without a schema probe', async (t) => {
  const prefix = uniqueTestPrefix('area_store');
  t.onTestFinished(async () => {
    await Promise.all(
      ['versions', 'blobs'].map((suffix) =>
        client.command({ query: `DROP TABLE IF EXISTS ${prefix}_file_${suffix}` }),
      ),
    );
  });
  const store = new ClickHouseFileStoreClient({
    client,
    prefix,
    database: 'default',
    username: 'tester',
    coordination: null,
    encryption: null,
    areas: DEFAULT_FILE_STORE_AREAS,
  });
  await store.ensureSchema();
  const paths = [
    'frame.json',
    '.shared/schema/file_store.json',
    'p/.shared/workflows/f/w/schedule.json',
    'p/.shared/workflows/f/w/state.json',
    'p/.shared/workflows/f/w/state-1234-payload.bin',
    'p/.shared/workflows/f/w/runs/r/meta.json',
    'p/.shared/workflows/f/w/data/part.json',
  ];
  const contents = (path: string) =>
    path.endsWith('.bin') ? { binary: new TextEncoder().encode(path) } : { string: path };
  await store.bulk(
    paths.map((path) => ({
      write: {
        ...withHash({ path, contents: contents(path) }),
        namespace: 'shared',
        version: '0',
        condition: { always: {} },
      },
    })),
    true,
    signal,
  );
  const [layout, classified, blobLayout, classifiedBlobs] = await Promise.all([
    client.query({
      query:
        "SELECT sorting_key FROM system.tables WHERE database='default' AND name={table:String}",
      query_params: { table: `${prefix}_file_versions` },
      format: 'JSONEachRow',
    }),
    client.query({
      query: `SELECT path,area FROM ${prefix}_file_versions FINAL ORDER BY path`,
      format: 'JSONEachRow',
    }),
    client.query({
      query:
        "SELECT sorting_key, primary_key, create_table_query FROM system.tables WHERE database='default' AND name={table:String}",
      query_params: { table: `${prefix}_file_blobs` },
      format: 'JSONEachRow',
    }),
    client.query({
      query: `SELECT path,area FROM ${prefix}_file_blobs ORDER BY path`,
      format: 'JSONEachRow',
    }),
  ]);
  expect(await layout.json()).toEqual([{ sorting_key: 'area, path, namespace, version' }]);
  expect(await classified.json()).toEqual(
    [...paths]
      .sort()
      .map((path) => ({ path, area: areaForPath(DEFAULT_FILE_STORE_AREAS, path)?.id ?? '' })),
  );
  expect(await classifiedBlobs.json()).toEqual(
    [...paths]
      .sort()
      .map((path) => ({ path, area: areaForPath(DEFAULT_FILE_STORE_AREAS, path)?.id ?? '' })),
  );
  const mixedReads = await store.bulk(
    paths.map((path) => ({ read: { path, namespace: 'shared', version: '0' } })),
    false,
    signal,
  );
  expect(mixedReads.map((result) => 'success' in result && result.success)).toEqual(
    paths.map((path) => ({ read: expect.objectContaining({ path, contents: contents(path) }) })),
  );
  expect(await blobLayout.json()).toEqual([
    {
      sorting_key: 'area, path, hash',
      primary_key: 'area, path',
      create_table_query: expect.stringContaining('index_granularity_bytes = 1048576'),
    },
  ]);
  const query = vi.spyOn(client, 'query');
  try {
    const path = paths[2];
    expect(
      (await store.read({ path, namespace: 'shared', version: '0' }, signal)).contents,
    ).toEqual({
      string: path,
    });
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0].query).toContain('area IN');
    expect(query.mock.calls[0][0].query).not.toContain('system.columns');
    expect(query.mock.calls[1][0].query).toContain('WHERE hash IN');
    expect(query.mock.calls[1][0].query).toContain('area IN');
    expect(query.mock.calls[1][0].query).toContain('(path, hash) IN');
    query.mockClear();
    const listing = await store.find(
      {
        patterns: ['**/*.json', '!**/.shared/**'],
        namespace: 'shared',
        version: '0',
        deletions: NOT_DELETED,
      },
      signal,
    );
    expect(listing.items.map(({ entry }) => entry.path)).toEqual(['frame.json']);
    expect(query.mock.calls[0][0].query).toContain('area NOT IN');
  } finally {
    query.mockRestore();
  }
});
