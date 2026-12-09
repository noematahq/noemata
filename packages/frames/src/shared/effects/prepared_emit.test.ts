import { expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { Table } from '@noemata/table/table.ts';
import type { ComposedEmitProps } from '@noemata/frames-schema/effects/composed_emit.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import {
  NODE_QUERY_SOURCE,
  type NodeQueryStep,
} from '../blocks/nodes/expressions/query/node_query.ts';
import { executeInMemoryPlan } from '../db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '../db/in_memory_schema.ts';
import { lowerNodeQuery } from '../testing/node_query_sql.ts';
import { detectionEmitSource } from '../workflows/detection/detection_emit_source.ts';
import { EMIT_SOURCE_QUERY, fixedSourcedEmit, prepareEmit } from './prepared_emit.ts';

const ambient = {
  timezone: 'UTC' as const,
  roundTimerange: false,
  timerange: { start: 0, end: 60_000 },
};

function execute(query: NodeQueryStep, table: Table): Table {
  const { node } = lowerNodeQuery(query, ambient, testDialect);
  const tables = new Map([[NODE_QUERY_SOURCE, table]]);
  const rendered = testDialect.render(node);
  const { plan, parameters } = planInMemoryQuery(
    testDialect.parseOrThrow(q.uncached, rendered.sql),
    inMemorySchemas(tables),
    rendered.parameters ?? {},
    testDialect,
  );
  if (!isInMemoryPlan(plan)) {
    throw new Error(plan.remote.reason);
  }
  return executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
}

it('composes detector fields into the emit projection without an intermediate table', () => {
  const table = Table.fromArrays({ service: ['checkout'], value: [3] });
  const bound = detectionEmitSource(testInterning.cached, 'threshold', false, table.names);
  if (!('bound' in bound)) {
    throw new TypeError('expected a bound source');
  }
  const source = bound.bound.items;
  const props: ComposedEmitProps = {
    log: {
      body: { identifier: 'severity' },
      attributes: { kind: { identifier: 'detection_kind' }, value: { sql: 'value * 2' } },
    },
  };
  const prepared = prepareEmit(props);
  const sourced = fixedSourcedEmit(testInterning.cached, props, source, false);
  const query = sourced;
  const separate = execute(
    prepared,
    execute({ query: EMIT_SOURCE_QUERY, arguments: source }, table),
  );
  expect(execute(query, table).toRecords()).toEqual(separate.toRecords());
  const first = lowerNodeQuery(query, ambient, testDialect).node;
  const next = lowerNodeQuery(
    query,
    { ...ambient, timerange: { start: 60_000, end: 120_000 } },
    testDialect,
  ).node;
  if (!QueryInvocationNode.is(first) || !QueryInvocationNode.is(next)) {
    throw new Error('Expected template invocations');
  }
  expect(next.prepared).toBe(first.prepared);
});

it('binds one module-level body for emits with the same authored clauses', () => {
  const table = Table.fromArrays({ service: ['a', 'b', 'c', 'd'], value: [1, 4, 3, 5] });
  const emit = (factor: number) =>
    prepareEmit({
      log: {
        body: { identifier: 'service' },
        attributes: { value: { sql: `value * ${factor}` } },
        where: 'value > 1',
        order_by: { by: { value: 'DESC' } },
        limit: 2,
      },
    });
  const doubled = emit(2);
  const tripled = emit(3);
  const node = (prepared: typeof doubled) => lowerNodeQuery(prepared, ambient, testDialect).node;
  const first = node(doubled);
  const other = node(tripled);
  if (!QueryInvocationNode.is(first) || !QueryInvocationNode.is(other)) {
    throw new Error('Expected template invocations');
  }
  expect({
    sameBody: other.prepared === first.prepared,
    rows: execute(doubled, table).toRecords().length,
  }).toEqual({ sameBody: true, rows: 2 });
});
