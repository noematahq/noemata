import { afterEach, beforeEach, expect, it } from 'vitest';
import { MemoryLayer } from '@noemata/cwd/file_layer/memory';
import {
  DEFAULT_FILE_STORE_AREAS,
  RESOURCE_LEDGER_AREA,
  areaScope,
} from '@noemata/cwd/file_store/areas';
import { textContents, withHash } from '@noemata/cwd/file_system';
import { fileResourceLedger } from '@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts';
import { stageResourceState } from './resource_state.ts';
import { upgradeResourceLedger } from './migrations/0005_frame_vocabulary/resource_ledger.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => {
  lifetime.abort();
});
const path = '.shared/resources/db.samples.json';
const fields = {
  name: '__nm_twice',
  declaration: '@frames/a.resources.json#twice',
  host: 'a',
  created_at_ms: 10,
  retired_at_ms: null,
  retain_until_ms: null,
  expression: 'Value * 2',
  type: 'UInt64',
  materialized_at_ms: 20,
};
const old = withHash({
  path,
  contents: { string: JSON.stringify({ format: 2, resources: [{ column: fields }] }) },
});
const layer = () =>
  new MemoryLayer({
    id: 'ledger',
    files: [old],
    scope: areaScope(DEFAULT_FILE_STORE_AREAS, RESOURCE_LEDGER_AREA),
  });

it('previews current ledgers without writing, applies once, and supports retry from stored format 3', async () => {
  const source = layer();
  const upgrade = await stageResourceState([source], lifetime.signal);
  const preview = fileResourceLedger({
    layers: upgrade.previewLayers,
    database: 'db',
    signal: lifetime.signal,
  });
  expect((await preview.read(['samples'], lifetime.signal))[0]?.resources).toEqual([
    {
      column: {
        name: '__nm_twice',
        source: 'db.samples',
        declaration: fields.declaration,
        frameId: 'a',
        createdAtMs: 10,
        retiredAtMs: null,
        retainUntilMs: null,
        expression: 'Value * 2',
        type: 'UInt64',
        materializedAtMs: 20,
      },
    },
  ]);
  expect(await source.read([{ path, hash: null }], lifetime.signal)).toEqual([{ file: old }]);
  await upgrade.apply(lifetime.signal);
  await upgrade.apply(lifetime.signal);
  const upgraded = upgradeResourceLedger(old);
  expect(await source.read([{ path, hash: null }], lifetime.signal)).toEqual([{ file: upgraded }]);
  await (await stageResourceState([source], lifetime.signal)).apply(lifetime.signal);
  expect(await source.read([{ path, hash: null }], lifetime.signal)).toEqual([{ file: upgraded }]);
});

it('refuses a ledger changed after planning without overwriting it', async () => {
  const source = layer();
  const upgrade = await stageResourceState([source], lifetime.signal);
  const concurrent = withHash({
    path,
    contents: { string: JSON.stringify({ format: 2, resources: [] }) },
  });
  await source.apply([{ write: concurrent }], lifetime.signal);
  await expect(upgrade.apply(lifetime.signal)).rejects.toThrow('Resource state changed');
  expect(await source.read([{ path, hash: null }], lifetime.signal)).toEqual([
    { file: concurrent },
  ]);
});

it('preserves every kind of ledger entry and refuses unknown or mixed formats', () => {
  const resources = [
    { column: fields },
    { index: { ...fields, type: 'bloom_filter' } },
    { projection: { ...fields, order_by: ['Timestamp'], columns: 'all' } },
    {
      rollup: {
        ...fields,
        hash: 'hash',
        state: 'backfilling',
        cutover_ms: 100,
        covered: { from_ms: 1, to_ms: 90 },
        ready_at_ms: null,
        shape: {
          grain_ms: 1000,
          dimensions: [],
          measures: ['count'],
          from: null,
          stable: 'db.stable',
          materialized_view: 'db.mv',
          retention_ms: null,
          definition: { timestamp: 'Timestamp', dimensions: [], where: [], states: [] },
        },
      },
    },
  ];
  const migrated: unknown = JSON.parse(
    textContents(
      upgradeResourceLedger(
        withHash({ path, contents: { string: JSON.stringify({ format: 2, resources }) } }),
      ).contents,
    ),
  );
  expect(migrated).toEqual({
    format: 3,
    resources: resources.map((resource) =>
      Object.fromEntries(
        Object.entries(resource).map(([kind, value]) => {
          const { host, ...rest } = value;
          return [kind, { ...rest, frame_id: host }];
        }),
      ),
    ),
  });
  for (const value of [
    { format: 4, resources: [] },
    { format: '2', resources: [] },
    { format: 2, resources: [{ column: { ...fields, frame_id: 'a' } }] },
  ]) {
    expect(() =>
      upgradeResourceLedger(withHash({ path, contents: { string: JSON.stringify(value) } })),
    ).toThrow();
  }
});

it('resumes a partially applied set of ledger files', async () => {
  const second = withHash({ ...old, path: '.shared/resources/db.other.json' });
  const source = new MemoryLayer({
    id: 'ledger',
    files: [old, second],
    scope: areaScope(DEFAULT_FILE_STORE_AREAS, RESOURCE_LEDGER_AREA),
  });
  const upgrade = await stageResourceState([source], lifetime.signal);
  await source.apply([{ write: upgradeResourceLedger(old) }], lifetime.signal);
  await upgrade.apply(lifetime.signal);
  expect(
    await source.read(
      [old, second].map(({ path }) => ({ path, hash: null })),
      lifetime.signal,
    ),
  ).toEqual([old, second].map((file) => ({ file: upgradeResourceLedger(file) })));
});
