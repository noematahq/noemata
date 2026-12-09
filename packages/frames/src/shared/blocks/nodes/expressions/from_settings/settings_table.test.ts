import { expect, test } from 'vitest';
import { settingsTable } from './settings_table.ts';

const rows = (keys?: readonly string[]) =>
  settingsTable(
    {
      db: { clickhouse: { cluster: null, replicas: 3 } },
      collect: { schema: { owner: 'noemata', default_retention: '7d' } },
      integrations: { clickhouse: { compatibility: '26.6' } },
    },
    keys,
  ).toRecords();

test('lists each setting as a dotted key and a text value, filtered by key', () => {
  expect({
    all: rows(),
    filtered: rows(['collect.schema.owner', 'db.clickhouse.replicas', 'db.missing']),
  }).toEqual({
    all: [
      { key: 'db.clickhouse.cluster', value: null },
      { key: 'db.clickhouse.replicas', value: '3' },
      { key: 'collect.schema.owner', value: 'noemata' },
      { key: 'collect.schema.default_retention', value: '7d' },
      { key: 'integrations.clickhouse.compatibility', value: '26.6' },
    ],
    filtered: [
      { key: 'collect.schema.owner', value: 'noemata' },
      { key: 'db.clickhouse.replicas', value: '3' },
    ],
  });
});
