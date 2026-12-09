import { describe, expect, test, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q } from '../query_node.ts';
import { NodeRead } from '../node_read.ts';
import { countingBuilds } from '../testing/counting_builds.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import { slotExpressionTemplate } from '../testing/slot_templates.ts';
import type { QueryExpressionNode } from '../query_node.ts';
import { DefinitionExpander } from './expand_definitions.ts';
import {
  constantOverPartitions,
  partitionMembers,
  tableExpander,
  tableScope,
} from './partition_members.ts';
import { entryReferences, NO_REFERENCES } from './reachability.ts';
import { structuralDialect } from './test_dialect.ts';
import type { ViewScalarSpec, ViewTableSpec } from './view_spec.ts';
import { projectedItem, withEntry } from './view_spec.ts';
import { tableIdentifiers } from './assembly.ts';

const host = q.uncached.subscript(q.uncached.ident('Resource'), q.uncached.string('host'));
const name = q.uncached.subscript(q.uncached.ident('Resource'), q.uncached.string('name'));

const row = (
  name: string,
  body: QueryExpressionNode,
  determines?: QueryExpressionNode[],
): ViewScalarSpec => ({
  body,
  item: projectedItem(q.cached, name, body),
  references: entryReferences(body, structuralDialect),
  internal: false,
  window: false,
  columns: undefined,
  readsColumn: true,
  wholeColumns: false,
  ...(determines !== undefined ? { determines } : {}),
});

/** A table whose `Epoch` hashes `Host`, a key of `Resource`, and the whole `Attributes` column. */
const table: ViewTableSpec = {
  ...tableIdentifiers(q.cached, 't', 't'),
  table: 't',
  scalars: new Map([
    ['Host', row('Host', host)],
    ['Name', row('Name', name)],
    [
      'State',
      row(
        'State',
        q.uncached.subscript(q.uncached.ident('Attributes'), q.uncached.string('state')),
      ),
    ],
    [
      'Epoch',
      row(
        'Epoch',
        q.uncached.call('cityHash64', [q.uncached.ident('Host'), q.uncached.ident('Attributes')]),
        [q.uncached.ident('Host'), q.uncached.ident('Attributes')],
      ),
    ],
  ]),
  aggregates: new Map([
    [
      'Total',
      {
        body: q.uncached.call('count'),
        references: NO_REFERENCES,
        entry: withEntry(q.cached, 'Total', q.uncached.call('count')),
        derived: false,
        measured: false,
      },
    ],
  ]),
};

const membersOf = (windows: QueryExpressionNode[][]) =>
  partitionMembers(
    windows,
    tableScope(table.scalars, []),
    table.scalars,
    structuralDialect,
    testInterning.cached,
  );
const members = membersOf([[q.uncached.ident('Epoch')]]);
const constant = (expression: QueryExpressionNode) =>
  constantOverPartitions(
    expression,
    [members],
    structuralDialect,
    tableExpander(table, structuralDialect, testInterning.cached),
  );
const equals = (left: QueryExpressionNode) =>
  q.uncached.binary(left, { equal: {} }, q.uncached.string('x'));

describe('constantOverPartition', () => {
  test('accepts members, their inline definitions, and whole member columns with any key', () => {
    expect({
      member: constant(equals(q.uncached.ident('Host'))),
      inline: constant(equals(host)),
      wholeColumn: constant(q.uncached.call('mapKeys', [q.uncached.ident('Attributes')])),
      keyOfWholeColumn: constant(equals(q.uncached.ident('State'))),
      parameter: constant(
        q.uncached.binary(
          q.uncached.ident('Host'),
          { equal: {} },
          q.uncached.param('h', 'x', 'string'),
        ),
      ),
    }).toEqual({
      member: true,
      inline: true,
      wholeColumn: true,
      keyOfWholeColumn: true,
      parameter: true,
    });
  });

  test('refuses another key of a map a member reads by key, aggregates, and subqueries', () => {
    expect({
      otherKey: constant(equals(q.uncached.ident('Name'))),
      wholeMap: constant(q.uncached.call('mapKeys', [q.uncached.ident('Resource')])),
      aggregate: constant(equals(q.uncached.ident('Total'))),
      opaque: constant(q.uncached.syntax.expression('Host = 1')),
    }).toEqual({ otherKey: false, wholeMap: false, aggregate: false, opaque: false });
  });

  test('treats a hash that declares nothing as its own only member', () => {
    const bare = membersOf([[q.uncached.call('cityHash64', [q.uncached.ident('Host')])]]);
    expect(
      constantOverPartitions(
        equals(q.uncached.ident('Host')),
        [bare],
        structuralDialect,
        tableExpander(table, structuralDialect, testInterning.cached),
      ),
    ).toBe(false);
  });

  test('without partitions, accepts an expression that expands and forms no canonical form', () => {
    const canonical = vi.spyOn(structuralDialect, 'canonicalExpression');
    try {
      const subquery = q.uncached.scalarSubquery(
        q.uncached.select({ items: [q.uncached.selectItem(q.uncached.number(1))] }),
      );
      expect({
        expands: constantOverPartitions(
          equals(q.uncached.ident('Name')),
          [],
          structuralDialect,
          tableExpander(table, structuralDialect, testInterning.cached),
        ),
        refused: constantOverPartitions(
          equals(subquery),
          [],
          structuralDialect,
          tableExpander(table, structuralDialect, testInterning.cached),
        ),
        canonicalized: canonical.mock.calls.length,
      }).toEqual({ expands: true, refused: false, canonicalized: 0 });
    } finally {
      canonical.mockRestore();
    }
  });

  test('keeps the members every window of a scalar shares', () => {
    const shared = membersOf([[q.uncached.ident('Epoch')], [q.uncached.ident('Host')]]);
    expect(
      constantOverPartitions(
        equals(q.uncached.ident('Host')),
        [shared],
        structuralDialect,
        tableExpander(table, structuralDialect, testInterning.cached),
      ),
    ).toBe(true);
    expect(
      constantOverPartitions(
        equals(q.uncached.ident('State')),
        [shared],
        structuralDialect,
        tableExpander(table, structuralDialect, testInterning.cached),
      ),
    ).toBe(false);
  });
});

describe('partition members of invocations', () => {
  /** The expander and the canonical form build the trees they rewrite; their conversion is separate. */
  const rewrites = [
    { owner: DefinitionExpander.prototype, method: 'expand' },
    { owner: structuralDialect, method: 'canonicalExpression' },
  ];
  const ident = (name: string) => q.uncached.ident(name);
  const invocations = [
    slotExpressionTemplate.bind({
      args: [ident('Host')],
      fallback: undefined,
      value: ident('Host'),
    }),
    slotExpressionTemplate.bind({
      args: [ident('Attributes')],
      fallback: ident('Name'),
      value: ident('Host'),
    }),
    slotExpressionTemplate.bind({ args: [], fallback: ident('State'), value: ident('Epoch') }),
  ];

  test('reads list, optional, and nested slots through the arguments', () => {
    const plain = invocations.map((invocation) => ({
      constant: constant(expandInvocations(invocation)),
      members: [...membersOf([[expandInvocations(invocation)]]).keys],
    }));
    const { result, builds } = countingBuilds(
      () =>
        invocations.map((invocation) => ({
          constant: constant(invocation),
          read: constantOverPartitions(
            NodeRead.of(invocation),
            [members],
            structuralDialect,
            tableExpander(table, structuralDialect, testInterning.cached),
          ),
          members: [...membersOf([[invocation]]).keys],
        })),
      rewrites,
    );
    expect({ result, builds }).toEqual({
      result: plain.map((expected) => ({ ...expected, read: expected.constant })),
      builds: 0,
    });
    expect(plain.map((expected) => expected.constant)).toEqual([true, false, true]);
  });
});
