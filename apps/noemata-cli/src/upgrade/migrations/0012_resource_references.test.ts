import { expect, it } from 'vitest';
import { textContents, withHash, type File } from '@noemata/cwd/file_system';
import { AuthoredFileError } from '../helpers/authored_file_error.ts';
import { upgradeResourceReferences } from './0012_resource_references.ts';

const POD = "ResourceAttributes['k8s.pod.name']";

const file = (value: unknown, path = '@frames/services/acceleration.resources.json') =>
  withHash({ path, contents: { string: JSON.stringify(value) } });

const parsed = (value: File) => JSON.parse(textContents(value.contents));

it('replaces column entry names in projections and rollup dimensions exactly once', () => {
  const before = file({
    resources: {
      pod: { enabled: false, column: { table: 'logs', expression: POD } },
      by_pod: {
        enabled: false,
        projection: { table: 'logs', order_by: ['pod', 'Timestamp'], columns: ['Body', 'pod'] },
      },
      pods: {
        enabled: true,
        rollup: {
          from: 'logs',
          dimensions: ['ServiceName', 'pod', { as: { Failed: "SeverityText = 'ERROR'" } }],
          measures: ['Requests'],
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  });
  const after = upgradeResourceReferences(before, 15);
  expect(parsed(after).resources).toEqual({
    pod: { enabled: false, column: { table: 'logs', expression: POD } },
    by_pod: {
      enabled: false,
      projection: { table: 'logs', order_by: [POD, 'Timestamp'], columns: ['Body', POD] },
    },
    pods: {
      enabled: true,
      rollup: {
        from: 'logs',
        dimensions: [
          'ServiceName',
          { as: { pod: POD } },
          { as: { Failed: "SeverityText = 'ERROR'" } },
        ],
        measures: ['Requests'],
        variants: { '1m': { grain: '1m' } },
      },
    },
  });
  expect(upgradeResourceReferences(after, 15)).toEqual(after);
});

it('leaves files after schema version 15, files without column names, and other file kinds', () => {
  const resources = {
    resources: {
      pod: { enabled: true, column: { table: 'logs', expression: POD } },
      by_pod: { enabled: true, projection: { table: 'logs', order_by: ['pod'] } },
    },
  };
  const physical = file({
    resources: {
      by_service: { enabled: true, projection: { table: 'logs', order_by: ['ServiceName'] } },
    },
  });
  const frame = file(resources, '@frames/services/index.frame.json');
  expect(upgradeResourceReferences(file(resources), 16)).toEqual(file(resources));
  expect(upgradeResourceReferences(physical, 15)).toEqual(physical);
  expect(upgradeResourceReferences(frame, 15)).toEqual(frame);
});

it('converts the names an overrides file declares itself', () => {
  const before = file(
    {
      resources: {
        pod: { enabled: true, column: { table: 'logs', expression: POD } },
        by_pod: { enabled: true, projection: { table: 'logs', order_by: ['pod', 'base_column'] } },
      },
    },
    '@frames/services/acceleration.resources.overrides.json',
  );
  expect(
    parsed(upgradeResourceReferences(before, 15)).resources.by_pod.projection.order_by,
  ).toEqual([POD, 'base_column']);
});

it('converts override entries that inherit their table alias from the base file', () => {
  const before = file(
    {
      resources: {
        pod: { column: { expression: POD } },
        by_pod: { projection: { table: 'logs', order_by: ['pod'] } },
        hour: { column: { table: 'logs', expression: "toStartOfHour(Timestamp, 'UTC')" } },
        by_hour: { projection: { order_by: ['hour'] } },
        inherited: { column: { index: 'bloom_filter' } },
        by_inherited: { projection: { order_by: ['Timestamp'], columns: ['inherited'] } },
      },
    },
    '@frames/services/acceleration.resources.overrides.json',
  );
  const converted = (resources: Record<string, unknown>) => {
    try {
      return parsed(upgradeResourceReferences(file({ resources }, before.path), 15)).resources;
    } catch (error) {
      return AuthoredFileError.is(error) ? error.message : String(error);
    }
  };
  const all = parsed(before).resources;
  expect({
    column_table: converted({ pod: all.pod, by_pod: all.by_pod }),
    projection_table: converted({ hour: all.hour, by_hour: all.by_hour }),
    expression: converted({ inherited: all.inherited, by_inherited: all.by_inherited }),
  }).toMatchInlineSnapshot(`
    {
      "column_table": {
        "by_pod": {
          "projection": {
            "order_by": [
              "ResourceAttributes['k8s.pod.name']",
            ],
            "table": "logs",
          },
        },
        "pod": {
          "column": {
            "expression": "ResourceAttributes['k8s.pod.name']",
          },
        },
      },
      "expression": "@frames/services/acceleration.resources.overrides.json:1:129: "inherited" names a column entry whose expression comes from the base file. Write that row expression here in place of the name, then rerun.",
      "projection_table": {
        "by_hour": {
          "projection": {
            "order_by": [
              "toStartOfHour(Timestamp, 'UTC')",
            ],
          },
        },
        "hour": {
          "column": {
            "expression": "toStartOfHour(Timestamp, 'UTC')",
            "table": "logs",
          },
        },
      },
    }
  `);
});

it('refuses names it cannot replace with an expression over the same table', () => {
  const refusal = (resources: Record<string, unknown>) => {
    try {
      upgradeResourceReferences(file({ resources }), 15);
    } catch (error) {
      return AuthoredFileError.is(error) ? error.message : String(error);
    }
    return null;
  };
  const projection = { enabled: true, projection: { table: 'logs', order_by: ['pod'] } };
  expect({
    template: refusal({
      pod: { enabled: true, use: './pods.templates.json#pod' },
      by_pod: projection,
    }),
    expression: refusal({
      pod: { enabled: true, column: { table: 'logs', expression: { '@expr/literal': POD } } },
      by_pod: projection,
    }),
    table: refusal({
      pod: { enabled: true, column: { table: 'spans', expression: POD } },
      by_pod: projection,
    }),
    name: refusal({
      'pod-name': { enabled: true, column: { table: 'logs', expression: POD } },
      pods: {
        enabled: true,
        rollup: {
          from: 'logs',
          dimensions: ['pod-name'],
          measures: ['Requests'],
          variants: { '1m': { grain: '1m' } },
        },
      },
    }),
  }).toMatchInlineSnapshot(`
    {
      "expression": "@frames/services/acceleration.resources.json:1:198: "pod" names a column entry whose expression is not text. Write its row expression here in place of the name, then rerun.",
      "name": "@frames/services/acceleration.resources.json:1:180: "pod-name" is not a valid name for a rollup dimension. Define the dimension as { "as": { "<name>": "ResourceAttributes['k8s.pod.name']" } }, then rerun.",
      "table": "@frames/services/acceleration.resources.json:1:181: "pod" names a column entry of table "spans". Write its row expression over this entry's table in place of the name, then rerun.",
      "template": "@frames/services/acceleration.resources.json:1:138: "pod" names a resource that \`use\` installs. Write its row expression here in place of the name, then rerun.",
    }
  `);
});
