import { describe, expect, it } from 'vitest';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import { integerValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import type {
  InMemoryQueryPlan,
  InMemoryQuerySource,
  InMemorySchema,
  InMemoryTableOperation,
} from '@noemata/sql/plan/query_plan.ts';
import { clickhouseDialect } from './dialect.ts';

function schema(columns: readonly string[]): InMemorySchema {
  return {
    columns: new Set(columns),
    unorderable: new Set(),
    scalar_types: new Map(columns.map((name) => [name, integerValueType(32, true)])),
  };
}

const SCHEMAS = new Map([
  ['wide', schema(['a', 'b', 'c', 'd', 'e'])],
  ['other', schema(['id', 'f', 'g'])],
]);

function plan(node: QueryNode) {
  const { plan: result } = planInMemoryQuery(node, SCHEMAS, {}, clickhouseDialect);
  if (!('in_memory' in result)) {
    throw new Error(`expected an in-memory plan, got remote: ${result.remote.reason}`);
  }
  return describePlan(result.in_memory);
}

/** Each operation as one line: a projection lists `output<-position`. */
function describePlan(plan: InMemoryQueryPlan<number>): {
  source: unknown;
  operations: string[];
} {
  return {
    source: describeSource(plan.source),
    operations: plan.operations.map(describeOperation),
  };
}

function describeSource(source: InMemoryQuerySource<number>): unknown {
  if ('external_table' in source) {
    return source.external_table.name;
  }
  if ('external_columns' in source) {
    const { name, columns, projects, positions } = source.external_columns;
    const read = columns.map(({ source, output }, index) =>
      source === output
        ? `${output}<-${positions[index]}`
        : `${output}<-${source}@${positions[index]}`,
    );
    return `${name}${projects ? ' project' : ''} ${read.join(' ')}`;
  }
  if ('subquery' in source) {
    return describePlan(source.subquery.plan);
  }
  if ('union_all' in source) {
    return { union_all: source.union_all.arms.map((arm) => describePlan(arm)) };
  }
  return {
    join: [describeSource(source.join.left), describeSource(source.join.right)],
    columns: source.join.columns.length,
  };
}

function describeOperation(operation: InMemoryTableOperation<number>): string {
  if ('project' in operation) {
    return `project ${operation.project.columns.map(({ source, output }) => `${output}<-${source}`).join(' ')}`;
  }
  return Object.keys(operation)[0]!;
}

const greaterThanOne = (column: string | string[]) =>
  q.uncached.binary(q.uncached.ident(column), { greater_than: {} }, q.uncached.number(1));

describe('pruneInMemoryPlan', () => {
  it('projects a source that a filter copies to the columns the plan reads', () => {
    expect(
      plan(
        q.uncached.select({
          from: q.uncached.ident('wide'),
          items: [q.uncached.selectItem(q.uncached.ident('a'))],
          where: greaterThanOne('c'),
        }),
      ),
    ).toEqual({ source: 'wide c<-2 a<-0', operations: ['filter', 'project a<-1'] });
  });

  it('projects a source that a sort copies to the columns the plan reads', () => {
    expect(
      plan(
        q.uncached.select({
          from: q.uncached.ident('wide'),
          items: [q.uncached.selectItem(q.uncached.ident('b'))],
          order_by: [q.uncached.sort(q.uncached.ident('e'), { direction: { desc: {} } })],
        }),
      ),
    ).toEqual({ source: 'wide e<-4 b<-1', operations: ['sort', 'project b<-1'] });
  });

  it('projects a source that a slice copies to the columns the plan reads', () => {
    expect(
      plan(
        q.uncached.select({
          from: q.uncached.ident('wide'),
          items: [q.uncached.selectItem(q.uncached.ident('a'))],
          fetch: { count: 10 },
        }),
      ),
    ).toEqual({ source: 'wide a<-0', operations: ['slice', 'project a<-0'] });
  });

  it('keeps every column in input order when the query selects them all', () => {
    expect(
      plan(
        q.uncached.select({
          from: q.uncached.ident('wide'),
          items: [q.uncached.selectStar()],
          where: greaterThanOne('a'),
        }),
      ),
    ).toEqual({ source: 'wide a<-0 b<-1 c<-2 d<-3 e<-4', operations: ['filter'] });
  });

  it('reads only the columns a computed item reads', () => {
    expect(
      plan(
        q.uncached.select({
          from: q.uncached.ident('wide'),
          items: [
            q.uncached.aliasedSelectItem(
              q.uncached.selectItem(greaterThanOne('d')),
              q.uncached.unqualifiedIdentifier('x'),
            ),
          ],
        }),
      ),
    ).toEqual({ source: 'wide d<-3', operations: ['compute', 'project x<-1'] });
  });

  it('reads one column when the plan reads none, so the rows survive', () => {
    expect(
      plan(
        q.uncached.select({
          from: q.uncached.ident('wide'),
          items: [q.uncached.selectItem(q.uncached.aggregate('count', { star: {} }))],
          where: q.uncached.binary(q.uncached.number(1), { equal: {} }, q.uncached.number(1)),
        }),
      ).source,
    ).toBe('wide a<-0');
  });

  it('reads the projection a select applies first as the source columns', () => {
    expect(
      plan(
        q.uncached.select({
          from: q.uncached.ident('wide'),
          items: [
            q.uncached.selectItem(q.uncached.ident('c')),
            q.uncached.aliasedSelectItem(
              q.uncached.selectItem(q.uncached.ident('a')),
              q.uncached.unqualifiedIdentifier('x'),
            ),
          ],
        }),
      ),
    ).toEqual({ source: 'wide project c<-2 x<-a@0', operations: [] });
  });

  it('drops the outputs of a subquery that the outer query does not read', () => {
    const inner = q.uncached.select({
      from: q.uncached.ident('wide'),
      items: [
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(q.uncached.ident('b')),
          q.uncached.unqualifiedIdentifier('x'),
        ),
        q.uncached.selectItem(q.uncached.ident('a')),
        q.uncached.selectItem(q.uncached.ident('d')),
      ],
      where: greaterThanOne('c'),
    });
    expect(
      plan(
        q.uncached.select({
          from: q.uncached.aliasedRelation(inner, q.uncached.unqualifiedIdentifier('s')),
          items: [q.uncached.selectItem(q.uncached.ident('x'))],
        }),
      ),
    ).toEqual({
      source: { source: 'wide c<-2 b<-1', operations: ['filter', 'project x<-1'] },
      operations: ['project x<-0'],
    });
  });

  it('projects a join before a filter copies it; each side reads the columns that the statement names', () => {
    // ClickHouse plans a join in memory only with the `ALL` strictness.
    const node = clickhouseDialect.parseOrThrow(
      q.uncached,
      'SELECT l.b FROM wide AS l ALL INNER JOIN other AS r ON l.a = r.id WHERE r.g > 1',
    );
    expect(plan(node)).toEqual({
      source: {
        join: ['wide a<-0 b<-1', 'other id<-0 g<-2'],
        columns: 4,
      },
      operations: ['project __join_1<-1 __join_3<-3', 'filter', 'project b<-0'],
    });
  });
});
