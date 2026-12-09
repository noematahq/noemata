import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q } from '../query_node.ts';
import { NodeRead } from '../node_read.ts';
import { countingBuilds } from '../testing/counting_builds.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import { slotExpressionTemplate, slotSelectTemplate } from '../testing/slot_templates.ts';
import type { QueryExpressionNode, QuerySelectNode } from '../query_node.ts';
import { DefinitionExpander } from './expand_definitions.ts';
import {
  and,
  disjunction,
  reachedScopeUnion,
  splitFilter,
  splitScope,
  userAggregateFilters,
  windowedWhere,
} from './narrowing.ts';
import { entryReferences, NO_REFERENCES } from './reachability.ts';
import { structuralDialect } from './test_dialect.ts';
import type {
  AggregateScope,
  ViewAggregateSpec,
  ViewScalarSpec,
  ViewSpec,
  ViewTableSpec,
} from './view_spec.ts';
import { projectedItem, viewBinding, withEntry } from './view_spec.ts';
import { tableIdentifiers } from './assembly.ts';
import { NO_MEMBERS } from './partition_members.ts';
import { structuralKey } from './with_entries.ts';

const scope = (column: string) =>
  q.uncached.binary(q.uncached.ident(column), { equal: {} }, q.uncached.number(1));

/** The `scope` of `column` as a filter of the user query. */
const own = (column: string) => splitFilter(scope(column), structuralDialect);

/** `predicate` as the scope of an aggregate. */
const scopeOf = (predicate: QueryExpressionNode): AggregateScope => ({
  predicate,
  disjuncts: splitScope(predicate, structuralDialect),
});

/** The `scope` of `column` as the scope of an aggregate. */
const aggregateScope = (column: string) => scopeOf(scope(column));

const COUNT = q.uncached.call('count');

/** The aggregate `name` of `count()` with `fields`. */
const counted = (
  name: string,
  fields: Omit<ViewAggregateSpec, 'body' | 'references' | 'entry'>,
): ViewAggregateSpec => ({
  body: COUNT,
  references: NO_REFERENCES,
  entry: withEntry(q.cached, name, COUNT),
  ...fields,
});

/** The row scalar `name` of `body` with `fields`. */
const rowScalar = (
  name: string,
  body: QueryExpressionNode,
  fields: Omit<ViewScalarSpec, 'body' | 'item'>,
): ViewScalarSpec => ({ body, item: projectedItem(q.cached, name, body), ...fields });

/** A view binding nothing above the tables. */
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
  aggregates: new Map([
    ['a', counted('a', { derived: true, measured: true, scope: aggregateScope('a') })],
    ['b', counted('b', { derived: true, measured: true, scope: aggregateScope('b') })],
    ['a2', counted('a2', { derived: true, measured: true, scope: aggregateScope('a') })],
    ['wide', counted('wide', { derived: true, measured: true })],
  ]),
};

/** Facts that exclude no column. */
const NO_COLUMNS: ReadonlySet<string> = new Set();

describe('reachedScopeUnion', () => {
  test('ORs the distinct scopes of the reached aggregates', () => {
    expect(
      reachedScopeUnion(
        table,
        NO_COLUMNS,
        spec,
        new Set(['a', 'b', 'a2']),
        [],
        false,
        structuralDialect,
      ),
    ).toEqual(q.uncached.binary(scope('a'), { or: {} }, scope('b')));
  });

  test('returns undefined when no aggregate scope can narrow the scan', () => {
    expect(
      reachedScopeUnion(table, NO_COLUMNS, spec, new Set(), [], false, structuralDialect),
    ).toBeUndefined();
    expect(
      reachedScopeUnion(
        table,
        NO_COLUMNS,
        spec,
        new Set(['a', 'wide']),
        [],
        false,
        structuralDialect,
      ),
    ).toBeUndefined();
  });

  test("joins the query's own aggregate filters into the union", () => {
    expect(
      reachedScopeUnion(
        table,
        NO_COLUMNS,
        spec,
        new Set(['a']),
        [own('c')],
        false,
        structuralDialect,
      ),
    ).toEqual(q.uncached.binary(scope('c'), { or: {} }, scope('a')));
    expect(
      reachedScopeUnion(table, NO_COLUMNS, spec, new Set(), [own('c')], false, structuralDialect),
    ).toEqual(scope('c'));
  });

  test('narrows a grouping select by lowered measure scopes only', () => {
    const authored: ViewTableSpec = {
      ...table,
      aggregates: new Map([
        ...table.aggregates,
        [
          'Errors',
          counted('Errors', { derived: false, measured: false, scope: aggregateScope('e') }),
        ],
      ]),
    };
    expect(
      reachedScopeUnion(
        authored,
        NO_COLUMNS,
        spec,
        new Set(['a', 'b']),
        [],
        true,
        structuralDialect,
      ),
    ).toEqual(q.uncached.binary(scope('a'), { or: {} }, scope('b')));
    expect(
      reachedScopeUnion(
        authored,
        NO_COLUMNS,
        spec,
        new Set(['Errors']),
        [],
        true,
        structuralDialect,
      ),
    ).toBeUndefined();
    expect(
      reachedScopeUnion(
        authored,
        NO_COLUMNS,
        spec,
        new Set(['a', 'Errors']),
        [],
        true,
        structuralDialect,
      ),
    ).toBeUndefined();
    expect(
      reachedScopeUnion(
        authored,
        NO_COLUMNS,
        spec,
        new Set(['a']),
        [own('c')],
        true,
        structuralDialect,
      ),
    ).toBeUndefined();
    expect(
      reachedScopeUnion(authored, NO_COLUMNS, spec, new Set(), [own('c')], true, structuralDialect),
    ).toBeUndefined();
  });

  test('returns undefined when a reached top-level binding aggregates', () => {
    const overall = q.uncached.aggregate('count', { star: {} });
    const bound: ViewSpec = {
      ...spec,
      scalars: new Map([['Overall', viewBinding(q.cached, 'Overall', overall, structuralDialect)]]),
      aggregating: new Set(['Overall']),
    };
    expect(
      reachedScopeUnion(table, NO_COLUMNS, bound, new Set(['a']), [], false, structuralDialect),
    ).toEqual(scope('a'));
    expect(
      reachedScopeUnion(
        table,
        NO_COLUMNS,
        bound,
        new Set(['a', 'Overall']),
        [],
        false,
        structuralDialect,
      ),
    ).toBeUndefined();
  });

  test('removes conjuncts that cannot narrow a grouping scan', () => {
    const state = q.uncached.subscript(q.uncached.ident('Attributes'), q.uncached.string('state'));
    const metric = q.uncached.binary(
      q.uncached.ident('MetricName'),
      { equal: {} },
      q.uncached.string('cpu'),
    );
    const scoped = (rest: QueryExpressionNode): ViewTableSpec => ({
      ...tableIdentifiers(q.cached, 't', 't'),
      table: 't',
      scalars: new Map([
        [
          'CpuState',
          rowScalar('CpuState', state, {
            references: entryReferences(state, structuralDialect),
            internal: false,
            window: false,
            columns: new Set(['Attributes']),
            readsColumn: true,
            wholeColumns: false,
          }),
        ],
      ]),
      aggregates: new Map([
        [
          'Busy',
          counted('Busy', {
            derived: true,
            measured: true,
            scope: scopeOf(q.uncached.binary(metric, { and: {} }, rest)),
          }),
        ],
      ]),
    });
    const union = (rest: QueryExpressionNode, folds: boolean) =>
      reachedScopeUnion(
        scoped(rest),
        NO_COLUMNS,
        spec,
        new Set(['Busy']),
        [],
        folds,
        structuralDialect,
      );
    const whole = (rest: QueryExpressionNode) => q.uncached.binary(metric, { and: {} }, rest);
    const idle = q.uncached.string('idle');

    // These predicates read `Attributes['state']` without matching a value.
    const unmatched = [
      q.uncached.binary(state, { not_equal: {} }, idle),
      q.uncached.binary(q.uncached.ident('CpuState'), { not_equal: {} }, idle),
      q.uncached.in(
        q.uncached.ident('CpuState'),
        { values: { expressions: [idle] } },
        { negated: true },
      ),
      q.uncached.unary({ not: {} }, q.uncached.binary(state, { equal: {} }, idle)),
      q.uncached.like(state, q.uncached.string('idle%'), { negated: true }),
      q.uncached.like(state, q.uncached.string('idle%')),
      q.uncached.between(state, q.uncached.number(1), q.uncached.number(5), { negated: true }),
      q.uncached.isNull(state, { negated: true }),
      q.uncached.in(q.uncached.ident('CpuState'), { values: { expressions: [idle] } }),
    ];
    for (const rest of unmatched.slice(0, -1)) {
      expect(union(rest, true)).toEqual(metric);
      expect(union(rest, false)).toEqual(whole(rest));
    }

    // Positive value matches and predicates over whole columns can narrow the scan.
    const kept = [
      unmatched[unmatched.length - 1]!,
      q.uncached.binary(q.uncached.ident('CpuState'), { equal: {} }, idle),
      q.uncached.binary(q.uncached.ident('Device'), { not_equal: {} }, q.uncached.string('lo')),
      q.uncached.binary(
        q.uncached.call('toStartOfHour', [q.uncached.ident('Ts')]),
        { greater_than: {} },
        q.uncached.number(0),
      ),
    ];
    for (const rest of kept) {
      expect(union(rest, true)).toEqual(whole(rest));
      expect(union(rest, false)).toEqual(whole(rest));
    }
  });

  test('resolves a self-referencing scalar to its physical column', () => {
    // The predicate reads a value from the physical `Attributes` column.
    const metric = q.uncached.binary(
      q.uncached.ident('MetricName'),
      { equal: {} },
      q.uncached.string('cpu'),
    );
    const rest = q.uncached.binary(
      q.uncached.subscript(q.uncached.ident('Attributes'), q.uncached.string('ok')),
      { not_equal: {} },
      q.uncached.string('true'),
    );
    const shadowed: ViewTableSpec = {
      ...tableIdentifiers(q.cached, 't', 't'),
      table: 't',
      scalars: new Map([
        [
          'Attributes',
          rowScalar('Attributes', q.uncached.call('mapUpdate', [q.uncached.ident('Attributes')]), {
            references: new Set(['Attributes']),
            internal: false,
            window: false,
            columns: new Set(['Attributes']),
            readsColumn: true,
            wholeColumns: true,
          }),
        ],
      ]),
      aggregates: new Map([
        [
          'Failures',
          counted('Failures', {
            derived: true,
            measured: true,
            scope: scopeOf(q.uncached.binary(metric, { and: {} }, rest)),
          }),
        ],
      ]),
    };
    expect(
      reachedScopeUnion(
        shadowed,
        NO_COLUMNS,
        spec,
        new Set(['Failures']),
        [],
        true,
        structuralDialect,
      ),
    ).toEqual(metric);
  });

  test('narrows a scan a reached window reads only by filters constant over its partition', () => {
    const windowed: ViewTableSpec = {
      ...tableIdentifiers(q.cached, 't', 't'),
      table: 't',
      scalars: new Map([
        [
          'Prev',
          rowScalar('Prev', q.uncached.ident('p'), {
            references: new Set(['p']),
            internal: true,
            window: true,
            columns: new Set(['v', 'a']),
            readsColumn: true,
            wholeColumns: true,
            partition: {
              keys: new Set([structuralKey(q.uncached.ident('a'))]),
              columns: new Set(['a']),
            },
          }),
        ],
        [
          'Model',
          rowScalar('Model', q.uncached.ident('a'), {
            references: new Set(['a']),
            internal: false,
            window: false,
            columns: new Set(['a']),
            readsColumn: true,
            wholeColumns: true,
          }),
        ],
        [
          'Blind',
          rowScalar('Blind', q.uncached.ident('p'), {
            references: new Set(['p']),
            internal: true,
            window: true,
            columns: new Set(['p']),
            readsColumn: true,
            wholeColumns: true,
            partition: NO_MEMBERS,
          }),
        ],
      ]),
      aggregates: new Map([
        ['Bytes', counted('Bytes', { derived: true, measured: true, scope: aggregateScope('a') })],
        ['Ticks', counted('Ticks', { derived: true, measured: true, scope: aggregateScope('b') })],
      ]),
    };
    const reached = new Set(['Bytes', 'Prev']);
    expect(
      reachedScopeUnion(windowed, NO_COLUMNS, spec, reached, [], false, structuralDialect),
    ).toEqual(scope('a'));
    expect(
      reachedScopeUnion(
        windowed,
        NO_COLUMNS,
        spec,
        reached,
        [own('Model')],
        false,
        structuralDialect,
      ),
    ).toEqual(q.uncached.binary(scope('Model'), { or: {} }, scope('a')));
    expect(
      reachedScopeUnion(windowed, NO_COLUMNS, spec, reached, [own('c')], false, structuralDialect),
    ).toBeUndefined();
    expect(
      reachedScopeUnion(
        windowed,
        NO_COLUMNS,
        spec,
        new Set(['Ticks', 'Prev']),
        [],
        false,
        structuralDialect,
      ),
    ).toBeUndefined();
    expect(
      reachedScopeUnion(
        windowed,
        NO_COLUMNS,
        spec,
        new Set(['Bytes', 'Blind']),
        [],
        false,
        structuralDialect,
      ),
    ).toBeUndefined();
  });

  test('leaves a conjunct that reads an unnarrowable column out of the scan, through the table scalars', () => {
    const and = (left: QueryExpressionNode, right: QueryExpressionNode) =>
      q.uncached.binary(left, { and: {} }, right);
    const indexed: ViewTableSpec = {
      ...tableIdentifiers(q.cached, 't', 't'),
      table: 't',
      scalars: new Map([
        [
          'Event',
          rowScalar('Event', q.uncached.ident('attrs'), {
            references: new Set(['attrs']),
            internal: false,
            window: false,
            columns: new Set(['attrs']),
            readsColumn: true,
            wholeColumns: true,
          }),
        ],
      ]),
      aggregates: new Map([
        [
          'Starts',
          counted('Starts', {
            derived: true,
            measured: true,
            scope: scopeOf(q.uncached.binary(scope('Event'), { and: {} }, scope('svc'))),
          }),
        ],
        [
          'Sessions',
          counted('Sessions', { derived: true, measured: true, scope: aggregateScope('Event') }),
        ],
        [
          'Hosts',
          counted('Hosts', { derived: true, measured: true, scope: aggregateScope('svc') }),
        ],
      ]),
    };
    const union = (names: string[], own: QueryExpressionNode[] = []) =>
      reachedScopeUnion(
        indexed,
        new Set(['attrs']),
        spec,
        new Set(names),
        own.map((filter) => splitFilter(filter, structuralDialect)),
        false,
        structuralDialect,
      );
    expect(union(['Starts'])).toEqual(scope('svc'));
    expect(union(['Starts', 'Hosts'])).toEqual(scope('svc'));
    expect(union(['Sessions'])).toBeUndefined();
    expect(union(['Sessions', 'Hosts'])).toBeUndefined();
    expect(union(['Hosts'], [scope('attrs')])).toBeUndefined();
    expect(
      union([], [q.uncached.binary(and(scope('Event'), scope('a')), { or: {} }, scope('b'))]),
    ).toEqual(q.uncached.binary(scope('a'), { or: {} }, scope('b')));
  });

  test('narrows as if no index covered the table when it has no narrowing facts', () => {
    expect(
      reachedScopeUnion(table, undefined, spec, new Set(['a']), [], false, structuralDialect),
    ).toEqual(scope('a'));
    expect(
      reachedScopeUnion(table, undefined, spec, new Set(), [own('c')], false, structuralDialect),
    ).toEqual(scope('c'));
  });
});

describe('disjunction', () => {
  test('ORs the distinct disjuncts of its predicates, flattening nested ORs', () => {
    const or = (left: QueryExpressionNode, right: QueryExpressionNode) =>
      q.uncached.binary(left, { or: {} }, right);
    expect(
      disjunction([or(scope('a'), scope('b')), scope('b'), or(scope('b'), scope('c'))]),
    ).toEqual(or(or(scope('a'), scope('b')), scope('c')));
    expect(disjunction([])).toBeUndefined();
  });

  test('drops a disjunct that only narrows another: `a OR (a AND b)` is `a`', () => {
    const narrower = q.uncached.binary(scope('a'), { and: {} }, scope('b'));
    expect(disjunction([scope('a'), narrower])).toEqual(scope('a'));
    expect(disjunction([narrower, scope('a')])).toEqual(scope('a'));
  });

  test('drops a disjunct whose conjunct is an OR the union already holds', () => {
    const either = q.uncached.binary(scope('a'), { or: {} }, scope('b'));
    const narrower = q.uncached.binary(either, { and: {} }, scope('c'));
    expect(disjunction([either, narrower])).toEqual(either);
    expect(disjunction([narrower, either])).toEqual(either);
    expect(disjunction([narrower, scope('a')])).toEqual(
      q.uncached.binary(narrower, { or: {} }, scope('a')),
    );
  });
});

describe('and', () => {
  test('conjoins two predicates and passes a lone one through', () => {
    expect(and(q.cached, scope('a'), scope('b'))).toEqual(
      q.uncached.binary(scope('a'), { and: {} }, scope('b')),
    );
    expect(and(q.cached, undefined, scope('b'))).toEqual(scope('b'));
    expect(and(q.cached, scope('a'), undefined)).toEqual(scope('a'));
    expect(and(q.cached, undefined, undefined)).toBeUndefined();
  });
});

describe('narrowing invocations', () => {
  const ident = (name: string): QueryExpressionNode => q.uncached.ident(name);
  /** The expander and the canonical form build the trees they rewrite; their conversion is separate. */
  const rewrites = [
    { owner: DefinitionExpander.prototype, method: 'expand' },
    { owner: structuralDialect, method: 'canonicalExpression' },
  ];

  test('takes the disjunction of predicates read through their arguments', () => {
    const predicates = [
      slotExpressionTemplate.bind({ args: [ident('a')], fallback: undefined, value: ident('b') }),
      q.uncached.binary(
        slotExpressionTemplate.bind({ args: [], fallback: scope('c'), value: ident('b') }),
        { or: {} },
        scope('a'),
      ),
      slotExpressionTemplate.bind({ args: [ident('a')], fallback: undefined, value: ident('b') }),
    ];
    const plain = disjunction(predicates.map((predicate) => expandInvocations(predicate)));
    const { result, builds } = countingBuilds(() => [
      disjunction(predicates),
      disjunction(predicates.map((predicate) => NodeRead.of(predicate))),
    ]);
    expect({ builds, result: result.map((union) => union?.structuralKey) }).toEqual({
      builds: 0,
      result: [plain?.structuralKey, plain?.structuralKey],
    });
  });

  test('reads the filters and the WHERE of a select through its arguments', () => {
    const windowed: ViewTableSpec = {
      ...tableIdentifiers(q.cached, 't', 't'),
      table: 't',
      scalars: new Map([
        [
          'Prev',
          rowScalar('Prev', ident('p'), {
            references: new Set(['p']),
            internal: true,
            window: true,
            columns: new Set(['v', 'a']),
            readsColumn: true,
            wholeColumns: true,
            partition: { keys: new Set(), columns: new Set(['a']) },
          }),
        ],
      ]),
      aggregates: new Map(),
    };
    const counted = q.uncached.selectItem(
      q.uncached.aggregate('count', { star: {} }, { filter: scope('a') }),
    );
    const invocations = [
      slotSelectTemplate.bind({
        columns: [counted],
        where: q.uncached.binary(scope('a'), { and: {} }, scope('v')),
        value: ident('x'),
        source: q.uncached.ident('t'),
      }),
      slotSelectTemplate.bind({
        columns: [],
        where: undefined,
        value: ident('x'),
        source: q.uncached.ident('t'),
      }),
    ];
    const read = (select: Parameters<typeof windowedWhere>[0]) => {
      const where = windowedWhere(
        select,
        windowed,
        undefined,
        spec,
        new Set(['Prev']),
        new Set(),
        structuralDialect,
      );
      return {
        filters: userAggregateFilters(select, windowed, spec, structuralDialect)?.map((filter) =>
          filter.map((disjunct) => disjunct.map(({ read }) => read.structuralKey)),
        ),
        pushed: where?.pushed.structuralKey,
        select: where?.select.structuralKey,
      };
    };
    // The template binds to a select, so its expansion and its read are selects.
    const plain = invocations.map((invocation) =>
      read(expandInvocations(invocation) as QuerySelectNode),
    );
    const { result, builds } = countingBuilds(
      () =>
        invocations.map((invocation) => read(NodeRead.of(invocation) as NodeRead<QuerySelectNode>)),
      rewrites,
    );
    expect({ result, builds }).toEqual({ result: plain, builds: 0 });
    expect(plain.map(({ pushed }) => pushed)).toEqual([scope('a').structuralKey, undefined]);
    // A select that keeps every conjunct comes back as the node it was. The template binds to a select.
    const kept = windowedWhere(
      invocations[0] as QuerySelectNode,
      windowed,
      undefined,
      spec,
      new Set(['Prev']),
      new Set(),
      structuralDialect,
    );
    expect(kept?.select).toBe(invocations[0]);
  });
});
