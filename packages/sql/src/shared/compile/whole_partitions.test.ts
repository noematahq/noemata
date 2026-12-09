import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { NodeRead } from '../node_read.ts';
import { q, type QueryExpressionNode, type QuerySelectNode } from '../query_node.ts';
import { countingBuilds } from '../testing/counting_builds.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import { absoluteTemplate } from '../testing/slot_templates.ts';
import { DefinitionExpander } from './expand_definitions.ts';
import { NO_REFERENCES } from './reachability.ts';
import { structuralDialect } from './test_dialect.ts';
import type { ViewAggregateSpec, ViewSpec, ViewTableSpec } from './view_spec.ts';
import { withEntry } from './view_spec.ts';
import { tableIdentifiers } from './assembly.ts';
import { aggregateBodies } from './whole_partitions.ts';

const spec: ViewSpec = {
  tables: { size: 0, keys: () => [], get: () => undefined, declaring: () => [] },
  scalars: new Map(),
  aggregating: new Set(),
  hidden: new Set(),
  parameters: {},
  build: testInterning.cached,
};

const table: ViewTableSpec = {
  ...tableIdentifiers(q.cached, 't', 't'),
  table: 't',
  scalars: new Map(),
  aggregates: new Map(),
};

/** An aggregate whose window-free body applies to groups that hold whole `Host` partitions. */
const aggregate: ViewAggregateSpec = {
  body: q.uncached.call('declared'),
  references: NO_REFERENCES,
  derived: false,
  measured: false,
  entry: withEntry(q.cached, 'Errors', q.uncached.call('declared')),
  wholePartitions: {
    body: q.uncached.call('whole'),
    references: NO_REFERENCES,
    entry: withEntry(q.cached, 'Errors', q.uncached.call('whole')),
    partition: 'Host',
    members: { keys: new Set(), columns: new Set(['Host']) },
  },
};

/** `SELECT abs(value) FROM t WHERE where GROUP BY Host, dimensions…`. */
const grouped = q.template(
  'statement',
  {
    dimensions: { list: 'grouping_element' },
    where: { optional: 'expression' },
    value: 'expression',
  },
  ({ dimensions, where, value }, tq) =>
    tq.select({
      items: [tq.selectItem(absoluteTemplate.nest({ value }))],
      from: tq.ident('t'),
      where,
      group_by: [tq.ident('Host'), dimensions],
    }),
);

describe('aggregateBodies', () => {
  test('reads list, optional, and nested slots through the arguments', () => {
    const ident = (name: string): QueryExpressionNode => q.uncached.ident(name);
    const equals = (name: string) =>
      q.uncached.binary(ident(name), { equal: {} }, q.uncached.number(1));
    const invocations = [
      grouped.bind({ dimensions: [], where: undefined, value: ident('v') }),
      grouped.bind({ dimensions: [ident('Other')], where: undefined, value: ident('v') }),
      grouped.bind({ dimensions: [], where: equals('Host'), value: ident('v') }),
      grouped.bind({ dimensions: [], where: equals('Other'), value: ident('v') }),
    ];
    const body = (select: Parameters<typeof aggregateBodies>[0]) =>
      aggregateBodies(select, table, spec, structuralDialect)(aggregate).structuralKey;
    // The template binds to a select, so its expansion and its read are selects.
    const plain = invocations.map((invocation) =>
      body(expandInvocations(invocation) as QuerySelectNode),
    );
    const { result, builds } = countingBuilds(
      () =>
        invocations.map((invocation) => body(NodeRead.of(invocation) as NodeRead<QuerySelectNode>)),
      [
        // The expander and the canonical form build the trees they rewrite; their conversion is separate.
        { owner: DefinitionExpander.prototype, method: 'expand' },
        { owner: structuralDialect, method: 'canonicalExpression' },
      ],
    );
    expect({ result, builds }).toEqual({ result: plain, builds: 0 });
    const whole = aggregate.wholePartitions!.body.structuralKey;
    const declared = aggregate.body.structuralKey;
    expect(plain).toEqual([whole, declared, whole, declared]);
  });
});
