import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { Table } from '@noemata/table/table.ts';
import {
  NODE_QUERY_TYPE,
  type NodeQueryStep,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { stepStatement } from '../../testing/node_query_sql.ts';
import {
  detectionEmitSource,
  emitSourceExpression,
  emitSourceOver,
  type BoundEmitSource,
  type DetectionEmitSource,
} from './detection_emit_source.ts';

/** The invocation of the emit source statement. */
function invocation(source: Expression): QueryInvocationNode {
  const step = (source as Record<string, unknown>)[NODE_QUERY_TYPE] as NodeQueryStep;
  const node: QueryNode = stepStatement(step, [undefined]);
  if (!QueryInvocationNode.is(node)) {
    throw new TypeError('expected a template invocation');
  }
  return node;
}

/** The bound source of `source`. */
function bound(source: DetectionEmitSource): BoundEmitSource {
  if (!('bound' in source)) {
    throw new TypeError('expected a bound source');
  }
  return source.bound;
}

const rows = [{ ServiceName: 'checkout', value: 3 }];
const COLUMNS = ['ServiceName', 'value'];

describe('detectionEmitSource', () => {
  test('builds one list of items for the columns, which every run binds', () => {
    const source = detectionEmitSource(testInterning.cached, 'threshold', true, COLUMNS);
    const { items } = bound(source);
    const first = invocation(emitSourceExpression(source, Table.fromDocuments(rows)));
    const next = invocation(
      emitSourceExpression(source, Table.fromDocuments([{ ServiceName: 'web', value: 1 }])),
    );
    expect({
      items: items.elements.length,
      bound: first.arguments[0] === items && next.arguments[0] === items,
      sameBody: next.prepared === first.prepared,
      equalColumns:
        bound(detectionEmitSource(testInterning.cached, 'threshold', true, COLUMNS)).items ===
        items,
      otherKind:
        bound(detectionEmitSource(testInterning.cached, 'changes', true, COLUMNS)).items === items,
      plain: bound(detectionEmitSource(testInterning.cached, 'threshold', false, COLUMNS)).items
        .elements.length,
    }).toEqual({
      // `*`, then the kind, the severity, the transition and `has_data`.
      items: 5,
      bound: true,
      sameBody: true,
      equalColumns: true,
      otherKind: false,
      plain: 3,
    });
  });

  test('selects every column with `*` unless it replaces one of them', () => {
    const items = (columns: readonly string[]) =>
      bound(detectionEmitSource(testInterning.cached, 'threshold', false, columns)).items;
    expect({
      // Tables with other columns share the items.
      shared: items(COLUMNS) === items(['HostName', 'value']),
      replaced: items([...COLUMNS, 'severity']).elements.length,
    }).toEqual({ shared: true, replaced: 4 });
  });

  test('rejects a table with other columns than the bound source', () => {
    const source = detectionEmitSource(testInterning.cached, 'threshold', true, COLUMNS);
    expect(() => emitSourceOver(source, Table.fromDocuments([{ ServiceName: 'cart' }]))).toThrow(
      TypeError,
    );
  });

  test('builds the items of each table for a source from data', () => {
    const source = detectionEmitSource(testInterning.cached, 'extract', false, null);
    const table = Table.fromDocuments([{ ServiceName: 'checkout', severity: 'warn' }]);
    const first = emitSourceOver(source, table);
    expect({
      columns: first.columns,
      items: first.items.elements.length,
      rebuilt: emitSourceOver(source, table).items !== first.items,
    }).toEqual({ columns: ['ServiceName', 'severity'], items: 2, rebuilt: true });
  });
});
