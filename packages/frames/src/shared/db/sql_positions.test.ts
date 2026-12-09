import { describe, expect, test } from 'vitest';
import { sqlPositionAtPath } from '@noemata/sql/sql_position_schema.ts';
import { frameDefinitionSchema } from '@noemata/frames-schema/document/frame_definition.ts';
import { pageDefinitionSchema } from '@noemata/frames-schema/document/page_definition.ts';
import { resourcesFileDefinitionSchema } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { workflowsFileDefinitionSchema } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { expressionSchema } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { Schema } from '@noemata/tinyschema';

function positions(schema: Schema, value: unknown, paths: string[]) {
  return Object.fromEntries(
    paths.map((path) => [
      path,
      sqlPositionAtPath(schema, path.match(/@(?:block|expr)\/[^/]+|[^/]+/g)!, value),
    ]),
  );
}

describe('authored SQL positions', () => {
  test('retains clause roles through nested queries, fragments, and dynamic choices', () => {
    const value = {
      '@expr/query': {
        from: { range_query: { sql: 'SELECT * FROM samples', resolution: 'none' } },
        select: {
          '@expr/case': {
            lookup: {
              from: { '@expr/get': 'mode' },
              cases: { other: ['Host'] },
              default: [{ as: { '0': 'sum(Value)' } }],
            },
          },
        },
        where: {
          '@expr/case': {
            lookup: {
              from: { '@expr/get': 'filter' },
              default: { sql: 'Host = {host:String}', parameters: { host: 'api' } },
            },
          },
        },
        group_by: ['Host', { '@expr/get': 'dimension' }],
        order_by: ['Host', { desc: {} }],
        limit: '10',
      },
    };
    expect(
      positions(expressionSchema, value, [
        '@expr/query/from/range_query/sql',
        '@expr/query/from/range_query/resolution',
        '@expr/query/select/@expr/case/lookup/default/0/as/0',
        '@expr/query/select/@expr/case/lookup/cases/other/0',
        '@expr/query/where/@expr/case/lookup/default/sql',
        '@expr/query/where/@expr/case/lookup/default/parameters/host',
        '@expr/query/group_by/0',
        '@expr/query/group_by/1/@expr/get',
        '@expr/query/order_by/0',
        '@expr/query/limit',
      ]),
    ).toEqual({
      '@expr/query/from/range_query/sql': 'statement',
      '@expr/query/from/range_query/resolution': undefined,
      '@expr/query/select/@expr/case/lookup/default/0/as/0': 'select_item',
      '@expr/query/select/@expr/case/lookup/cases/other/0': 'select_item',
      '@expr/query/where/@expr/case/lookup/default/sql': 'predicate',
      '@expr/query/where/@expr/case/lookup/default/parameters/host': undefined,
      '@expr/query/group_by/0': 'group_by',
      '@expr/query/group_by/1/@expr/get': undefined,
      '@expr/query/order_by/0': 'order_by',
      '@expr/query/limit': 'row_count',
    });
  });

  test('describes view SQL separately from labels and route parameter names', () => {
    const value = {
      scope: { params: [{ service: 'ServiceName' }] },
      view: {
        tables: {
          samples: {
            table: {
              from: { query: 'SELECT * FROM raw' },
              timestamp: 'Timestamp',
              where: 'Value > 0',
              with: { Total: 'sum(Value)' },
            },
          },
        },
      },
    };
    expect(
      positions(frameDefinitionSchema, value, [
        'scope/params/0/service',
        'view/tables/samples/table/from/query',
        'view/tables/samples/table/timestamp',
        'view/tables/samples/table/where',
        'view/tables/samples/table/with/Total',
      ]),
    ).toEqual({
      'scope/params/0/service': 'identifier',
      'view/tables/samples/table/from/query': 'statement',
      'view/tables/samples/table/timestamp': 'expression',
      'view/tables/samples/table/where': 'predicate',
      'view/tables/samples/table/with/Total': 'expression',
    });
    const page = {
      page: {
        '@block/plot': {
          line_y: {
            from: 'samples',
            y: 'sum(Value)',
            color: { literal: 'red' },
            title: 'SELECT rate',
          },
        },
      },
    };
    expect(
      positions(pageDefinitionSchema, page, [
        'page/@block/plot/line_y/from',
        'page/@block/plot/line_y/y',
        'page/@block/plot/line_y/color/literal',
        'page/@block/plot/line_y/title',
      ]),
    ).toEqual({
      'page/@block/plot/line_y/from': 'relation',
      'page/@block/plot/line_y/y': 'expression',
      'page/@block/plot/line_y/color/literal': undefined,
      'page/@block/plot/line_y/title': undefined,
    });
  });

  test('distinguishes resource expressions, identifiers, predicates, and data types', () => {
    const value = {
      resources: {
        field: {
          enabled: false,
          column: { table: 'samples', expression: 'lower(Host)', type: 'LowCardinality(String)' },
        },
        rollup: {
          enabled: false,
          rollup: {
            from: 'samples',
            dimensions: ['Host'],
            measures: [{ as: { Total: 'sum(Value)' } }],
            where: 'Value > 0',
            variants: { minute: { grain: '1m' } },
          },
        },
      },
    };
    expect(
      positions(resourcesFileDefinitionSchema, value, [
        'resources/field/column/table',
        'resources/field/column/expression',
        'resources/field/column/type',
        'resources/rollup/rollup/dimensions/0',
        'resources/rollup/rollup/measures/0/as/Total',
        'resources/rollup/rollup/where',
        'resources/rollup/rollup/variants/minute/grain',
      ]),
    ).toEqual({
      'resources/field/column/table': 'relation',
      'resources/field/column/expression': 'expression',
      'resources/field/column/type': 'data_type',
      'resources/rollup/rollup/dimensions/0': 'identifier',
      'resources/rollup/rollup/measures/0/as/Total': 'expression',
      'resources/rollup/rollup/where': 'predicate',
      'resources/rollup/rollup/variants/minute/grain': undefined,
    });
  });

  test('describes detector predicates and emitted values', () => {
    const value = {
      workflows: {
        threshold: {
          enabled: true,
          execute: {
            threshold: {
              from: 'samples',
              value: 'sum(Value)',
              require: 'count() > 0',
              alert: { levels: { warning: { gt: 10 } } },
              attributes: { host: { sql: 'Host' } },
              recommend: { where: 'Value > 10', body: { literal: 'Review this host' } },
            },
          },
        },
      },
    };
    expect(
      positions(workflowsFileDefinitionSchema, value, [
        'workflows/threshold/execute/threshold/from',
        'workflows/threshold/execute/threshold/value',
        'workflows/threshold/execute/threshold/require',
        'workflows/threshold/execute/threshold/attributes/host/sql',
        'workflows/threshold/execute/threshold/recommend/where',
        'workflows/threshold/execute/threshold/recommend/body/literal',
      ]),
    ).toEqual({
      'workflows/threshold/execute/threshold/from': 'relation',
      'workflows/threshold/execute/threshold/value': 'expression',
      'workflows/threshold/execute/threshold/require': 'predicate',
      'workflows/threshold/execute/threshold/attributes/host/sql': 'expression',
      'workflows/threshold/execute/threshold/recommend/where': 'predicate',
      'workflows/threshold/execute/threshold/recommend/body/literal': undefined,
    });
  });
});

test.each([
  [
    { '@block/filter_bar': { filters: [{ expression: 'Value > 0' }] } },
    ['@block/filter_bar', 'filters', 0, 'expression'],
    'predicate',
  ],
  [{ '@block/facet': { field: 'Host' } }, ['@block/facet', 'field'], 'identifier'],
  [
    { '@block/field_filter': { field: 'Host', placeholder: 'Host' } },
    ['@block/field_filter', 'field'],
    'identifier',
  ],
  [
    { '@block/table': { from: 'samples', columns: ['sum(Value)'] } },
    ['@block/table', 'columns', 0],
    'expression',
  ],
])('declares the SQL role of a block input: %j', (value, path, role) => {
  expect(sqlPositionAtPath(blockSchema, path as (string | number)[], value)).toBe(role);
});
