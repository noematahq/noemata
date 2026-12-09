import { afterEach, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { overlayPathFor } from '@noemata/frames-store/file_kinds.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { ALL_CATALOG_FILES } from '../catalog/catalog_filter.ts';
import type { ResourceChecks } from '../db/resources/check_resources.ts';
import { testColumnCodec, testColumnType, testIndexType } from '../testing/column_type.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { testProjectionItem } from '../testing/projection_item.ts';
import { passThroughViewDialect } from '../testing/test_view_dialect.ts';
import type { FrameStore } from './frame_store.ts';

const CHECKS: ResourceChecks = {
  deployment: 'noemata',
  dialect: passThroughViewDialect(clickhouseDialect),
  projectionItem: testProjectionItem(clickhouseDialect),
  columnType: testColumnType,
  columnCodec: testColumnCodec,
  indexType: testIndexType,
  supports: () => ({ ok: true }),
};

const NAMESPACES = '@frames/logs/namespaces.resources.json';
const BODIES = '@frames/logs/bodies.resources.json';

const column = (expression: string, enabled: boolean): ResourcesFileDefinition => ({
  resources: { column: { enabled, column: { table: 'logs', expression } } },
});

const FILES = {
  '@frames/logs/index.frame.json': {
    view: { tables: { logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } } } },
  },
  [NAMESPACES]: column("ResourceAttributes['service.namespace']", false),
  [BODIES]: column('lower(Body)', false),
};

/** Enables the `column` entry of the namespaces file. */
const ENABLE_NAMESPACES = new Map([
  [overlayPathFor(NAMESPACES)!, JSON.stringify({ resources: { column: { enabled: true } } })],
]);

/** Whether each resources file's `column` entry is enabled, by path. */
async function enabledByPath(store: FrameStore): Promise<Record<string, boolean>> {
  const { files, errors } = await store.listResourceEntries(ALL_CATALOG_FILES);
  expect(errors).toEqual(new Map());
  return Object.fromEntries(
    files.map(({ path, entries }) => [path, entries.find(({ key }) => key === 'column')!.enabled]),
  );
}

const stores: FrameStore[] = [];

afterEach(() => {
  // A derived store is disposed before its base.
  stores.reverse().forEach((store) => store.dispose());
  stores.length = 0;
});

it('applies injected overlays and rereads only files with changed overlays', async () => {
  const fixture = await createFrameFixture(FILES);
  const base = fixture.store({ resources: CHECKS });
  stores.push(base);
  expect(await enabledByPath(base)).toEqual({ [BODIES]: false, [NAMESPACES]: false });
  fixture.reads.clear();

  const derived = base.withInjectedOverlays(ENABLE_NAMESPACES);
  stores.push(derived);
  expect(await enabledByPath(derived)).toEqual({ [BODIES]: false, [NAMESPACES]: true });
  expect(Object.fromEntries(fixture.reads)).toEqual({ [NAMESPACES]: 1 });
  expect(await enabledByPath(base)).toEqual({ [BODIES]: false, [NAMESPACES]: false });
});

it('reads files from the updated tree in both stores', async () => {
  const fixture = await createFrameFixture(FILES);
  const base = fixture.store({ resources: CHECKS });
  stores.push(base);
  const derived = base.withInjectedOverlays(ENABLE_NAMESPACES);
  stores.push(derived);
  expect(await enabledByPath(derived)).toEqual({ [BODIES]: false, [NAMESPACES]: true });

  await fixture.write(BODIES, column('lower(Body)', true));
  await fixture.write(NAMESPACES, column("ResourceAttributes['service.name']", false));
  expect(await enabledByPath(derived)).toEqual({ [BODIES]: true, [NAMESPACES]: true });
  expect(await enabledByPath(base)).toEqual({ [BODIES]: true, [NAMESPACES]: false });
});
