import { describe, expect, test, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { invocationRoot } from '@noemata/sql/testing/invocation_root.ts';
import type { QueryFragmentObject } from '@noemata/sql/query_fragment.ts';
import type { Resolution } from '@noemata/std/resolution.ts';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import {
  levelContext,
  q,
  type QueryNode,
  type QueryRenderContext,
  type QuerySelectNode,
} from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { AnyQueryExpression } from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import { TableExpressionTextError } from '@noemata/sql/table_expression_text_error.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { planSQL } from '../../../../db/engine_plan.ts';
import { TIME_BUCKET } from '../../../../db/frame_runtime.ts';
import type { DBQueryContext, FrameRuntime } from '../../../../db/frame_runtime.ts';
import {
  COMPILE_AGAINST_VIEW,
  compileMockNode,
  compileOverView,
  createMockFrameRuntime,
} from '../../testing/create_mock_db_runtime.ts';
import { parameterizedViewOf } from '../../../../testing/view_fixtures.ts';
import { authoredQueryOf } from '../../../../testing/lower_authored_expression.ts';
import { secondBuildConstructions } from '../../../../testing/second_build_constructions.ts';
import { lowerNodeQuery, runLevelContext } from '../../../../testing/node_query_sql.ts';
import { SubquerySettingsError } from './subquery_settings_error.ts';
import { TimeseriesResolutionNoneError } from './query_errors.ts';
import {
  definitionQueryNode,
  loweringForms,
  StructuredRangeQueryNode,
  StructuredTimeseriesQueryNode,
  type AuthoredStructuredQueryNode,
} from './authored_structured_query_node.ts';
import {
  lowerAuthoredRelation,
  lowerSelectClauses,
  type QueryAmbientContext,
} from './lower_query_expression.ts';
import { StructuredNodeQueryNode } from './node_query.ts';
import {
  QueryDefinitionNode,
  type StructuredQueryDefinitionType,
} from './query_definition_node.ts';

/** Lowers `expr` as `query` binds it; a call without `query` lowers it as an unowned input. */
function lower(
  expr: AnyQueryExpression,
  ambient: QueryAmbientContext,
  query: AuthoredStructuredQueryNode = authoredQueryOf(expr),
) {
  return query.lower(query.walk.reconstruct([]), ambient, testDialect);
}

/**
 * The node of `expr` as a document defines it: its lowerings build with the
 * cached builders of the test table, so equal text lowers to one node.
 */
function definedQueryOf(expr: AnyQueryExpression): AuthoredStructuredQueryNode {
  const type = Object.keys(expr)[0] as StructuredQueryDefinitionType;
  return definitionQueryNode(new QueryDefinitionNode(type, expr, testInterning.cached));
}

/** The lowered node as the SQL the dialect prints for it. */
function sqlOf(node: QueryNode): QueryFragmentObject {
  const { sql, parameters } = testDialect.render(node);
  return parameters === undefined ? { sql } : { sql, parameters };
}

/** The render contexts of the levels nested in `from` below `node`, outermost first. */
function nestedContexts(input: QueryNode): (QueryRenderContext | undefined)[] {
  const contexts: (QueryRenderContext | undefined)[] = [];
  const node = invocationRoot(input);
  let current = node.kind === 'select' ? node.body.from : undefined;
  while (current !== undefined) {
    const inner = invocationRoot(
      current.kind === 'aliased_relation' ? current.body.relation : current,
    );
    if (inner.kind === 'syntax' && inner.body.context !== undefined) {
      contexts.push(inner.body.context);
      break;
    }
    if (!(inner.kind === 'select')) {
      break;
    }
    contexts.push(inner.body.context);
    current = inner.body.from;
  }
  return contexts;
}

/** The prepared body of `node`, an invocation, or `undefined` for a node without slots. */
function preparedOf(node: QueryNode): QueryNode | undefined {
  return QueryInvocationNode.is(node) ? node.prepared : undefined;
}

/** The node a relation slot holds, seen through its alias. */
function innerNode(input: QueryNode): QueryNode {
  const node = invocationRoot(input);
  if (node.kind === 'aliased_relation') {
    return innerNode(node.body.relation);
  }
  return node;
}

/** The context a node carries, `undefined` for a slot holding plain SQL. */
function contextOf(slot: unknown): QueryRenderContext | undefined {
  if (slot === null || typeof slot !== 'object') {
    return undefined;
  }
  const node = innerNode(slot as QueryNode);
  if (node.kind === 'syntax') {
    return node.body.context;
  }
  return levelContext(node);
}

function selectBody(input: QueryNode): QuerySelectNode['body'] {
  const node = invocationRoot(input);
  if (!(node.kind === 'select')) {
    throw new Error('expected a select node');
  }
  return node.body;
}

const RANGE = { start: 1_000, end: 2_000 };

/** Fixed reference instant so relative bounds resolve deterministically. */
const NOW = 1_700_000_000_000;
const MINUTE = 60_000;
const HOUR = 3_600_000;

describe('lowerQueryExpression — context propagation', () => {
  test('@expr/unbound_query ignores the outer timerange', () => {
    const lowered = lower(
      { '@expr/unbound_query': 'SELECT 1' },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.timerange).toBeUndefined();
    expect(lowered.authored).toBe('SELECT 1');
  });

  test('@expr/unbound_query reads timerange from the input only', () => {
    const lowered = lower(
      { '@expr/unbound_query': { sql: 'SELECT 1', timerange: { start: 500, end: 1500 } } },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.timerange).toEqual({ start: 500, end: 1500 });
  });

  test('@expr/query inherits the outer timerange when present', () => {
    const lowered = lower(
      { '@expr/query': 'SELECT 1' },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.timerange).toEqual(RANGE);
  });

  test('@expr/query runs without a timerange when none is in scope', () => {
    const lowered = lower(
      { '@expr/query': 'SELECT 1' },
      { timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.timerange).toBeUndefined();
  });

  test('@expr/range_query throws when the outer timerange is undefined', () => {
    expect(() =>
      lower({ '@expr/range_query': 'SELECT 1' }, { timezone: 'UTC', roundTimerange: false }),
    ).toThrow(/requires TimerangeContext/);
  });

  test('@expr/timeseries_query throws when the outer timerange is undefined', () => {
    expect(() =>
      lower({ '@expr/timeseries_query': 'SELECT 1' }, { timezone: 'UTC', roundTimerange: false }),
    ).toThrow(/requires TimerangeContext/);
  });

  test('@expr/timeseries_query defaults resolution to "high"', () => {
    const lowered = lower(
      { '@expr/timeseries_query': 'SELECT 1' },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.resolution).toBe('high');
  });

  test('input resolution overrides the timeseries default', () => {
    const lowered = lower(
      { '@expr/timeseries_query': { sql: 'SELECT 1', resolution: 'low' } },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.resolution).toBe('low');
  });

  test('forwards transform from the input', () => {
    const lowered = lower(
      {
        '@expr/query': {
          sql: 'SELECT 1',
          timerange: { transform: { shift: 'previous_period' } },
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.transform).toEqual({ shift: 'previous_period' });
  });

  test('keeps the comparison on a nested level that inherits a previous_period shift', () => {
    const comparison = { value: -1, unit: 'days' } as const;
    const lowered = lower(
      {
        '@expr/query': {
          from: { query: { from: 'spans', select: { as: { n: 'count()' } } } },
          timerange: { transform: { shift: 'previous_period' } },
        },
      },
      { timerange: { ...RANGE, comparison }, timezone: 'UTC', roundTimerange: false },
    );
    expect({
      root: lowered.context.timerange,
      nested: nestedContexts(lowered.node).map((context) => context?.timerange),
    }).toEqual({ root: { ...RANGE, comparison }, nested: [{ ...RANGE, comparison }] });
  });

  test('forwards timezone from the outer context', () => {
    const lowered = lower(
      { '@expr/query': 'SELECT 1' },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.timezone).toBe('UTC');
  });

  test('derives the width over the transformed window, which is what the rows cover', () => {
    // Expanding half an hour on each side doubles the window, and its rows are
    // bucketed across the whole of it.
    const lowered = lower(
      {
        '@expr/timeseries_query': {
          sql: 'SELECT 1',
          resolution: 'low',
          timerange: { transform: { expand: { value: 30, unit: 'minutes' } } },
        },
      },
      { timerange: { start: 0, end: HOUR }, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.interval).toEqual({ value: 10, unit: 'minutes' });
  });

  test('an unbucketed query carries no width', () => {
    const lowered = lower(
      { '@expr/query': 'SELECT 1' },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.interval).toBeUndefined();
  });
});

/**
 * The authored `resolution` reaches the SQL only as this width: every consumer
 * reads `context.interval` and derives nothing of its own (which
 * `bucket_width_agreement.test.ts` pins). A clamp the derivation dropped would
 * therefore be dropped everywhere, and a timeseries would silently bucket at
 * the unclamped ladder step.
 */
describe('lowerQueryExpression — the bucket width a resolution resolves to', () => {
  const CASES: Array<[string, number, Resolution, TimeInterval]> = [
    ['5m at high', 5 * MINUTE, 'high', { value: 5, unit: 'seconds' }],
    ['1h at low', HOUR, 'low', { value: 5, unit: 'minutes' }],
    ['12h at low', 12 * HOUR, 'low', { value: 1, unit: 'hours' }],
    [
      '5m at high, floored at 1m',
      5 * MINUTE,
      { high: { min_interval: { value: 1, unit: 'minutes' } } },
      { value: 1, unit: 'minutes' },
    ],
    [
      '5m at low, floored at 1m',
      5 * MINUTE,
      { low: { min_interval: { value: 1, unit: 'minutes' } } },
      { value: 1, unit: 'minutes' },
    ],
    [
      '12h at high, capped at 1m',
      12 * HOUR,
      { high: { max_interval: { value: 1, unit: 'minutes' } } },
      { value: 1, unit: 'minutes' },
    ],
  ];

  test.each(CASES)('%s', (_label, windowMs, resolution, expected) => {
    const lowered = lower(
      { '@expr/timeseries_query': { sql: 'SELECT 1', resolution } },
      { timerange: { start: 0, end: windowMs }, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.interval).toEqual(expected);
  });

  test('a structured body derives the same width as a raw one', () => {
    const lowered = lower(
      { '@expr/timeseries_query': { from: 'spans', select: 'count()', resolution: 'low' } },
      { timerange: { start: 0, end: HOUR }, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.interval).toEqual({ value: 5, unit: 'minutes' });
  });
});

describe('lowerQueryExpression — @expr/unbound_query timerange bounds', () => {
  test('an absolute unix-ms number passes through unchanged', () => {
    const lowered = lower(
      { '@expr/unbound_query': { sql: 'SELECT 1', timerange: { start: 500, end: 1500 } } },
      { now: NOW, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.timerange).toEqual({ start: 500, end: 1500 });
  });

  test('date-math strings resolve against `now`', () => {
    const lowered = lower(
      { '@expr/unbound_query': { sql: 'SELECT 1', timerange: { start: 'now-1h', end: 'now' } } },
      { now: NOW, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.timerange).toEqual({ start: NOW - HOUR, end: NOW });
  });

  test('an ISO string resolves to its absolute instant', () => {
    const lowered = lower(
      {
        '@expr/unbound_query': {
          sql: 'SELECT 1',
          timerange: { start: '2020-01-01T00:00:00Z', end: '2020-01-02T00:00:00Z' },
        },
      },
      { now: NOW, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.timerange).toEqual({
      start: Date.parse('2020-01-01T00:00:00Z'),
      end: Date.parse('2020-01-02T00:00:00Z'),
    });
  });

  test('a { value, unit } interval resolves against `now`', () => {
    const lowered = lower(
      {
        '@expr/unbound_query': {
          sql: 'SELECT 1',
          timerange: { start: { value: -30, unit: 'minutes' } },
        },
      },
      { now: NOW, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.timerange).toEqual({ start: NOW - 30 * 60_000, end: NOW });
  });

  test('`end` defaults to `now` when only `start` is given', () => {
    const lowered = lower(
      { '@expr/unbound_query': { sql: 'SELECT 1', timerange: { start: 'now-1h' } } },
      { now: NOW, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.timerange).toEqual({ start: NOW - HOUR, end: NOW });
  });

  test('a timerange holding only a transform leaves the window unset', () => {
    const lowered = lower(
      {
        '@expr/unbound_query': {
          sql: 'SELECT 1',
          timerange: { transform: { shift: 'previous_period' } },
        },
      },
      { now: NOW, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.timerange).toBeUndefined();
    expect(lowered.context.transform).toEqual({ shift: 'previous_period' });
  });
});

describe('lowerQueryExpression — resolution "none"', () => {
  test('@expr/query with resolution "none" leaves the DB resolution unset', () => {
    const lowered = lower(
      { '@expr/query': { sql: 'SELECT 1', resolution: 'none' } },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.resolution).toBeUndefined();
  });

  test('@expr/unbound_query with resolution "none" leaves the DB resolution unset', () => {
    const lowered = lower(
      { '@expr/unbound_query': { sql: 'SELECT 1', resolution: 'none' } },
      { now: NOW, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.resolution).toBeUndefined();
  });

  test('@expr/timeseries_query with resolution "none" throws', () => {
    // The literal `'none'` is illegal on a timeseries at the type and schema
    // level; the runtime guard covers the one path that still reaches it — a
    // `resolution` *expression* (which is allowed) resolving to 'none'. Drive
    // exactly that: the walk lifts the expression, `reconstruct` inlines the
    // resolved 'none', and the lowering sees it — no cast needed.
    const query = new StructuredTimeseriesQueryNode(
      { sql: 'SELECT 1', resolution: { '@expr/get_context': 'grain' } },
      null,
    );
    expect(() =>
      query.lower(
        query.walk.reconstruct(['none']),
        { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
        testDialect,
      ),
    ).toThrow(TimeseriesResolutionNoneError);
  });
});

describe('lowerQueryExpression — body shape', () => {
  test('plain SQL text lowers to its parse and is kept as the authored source', () => {
    const lowered = lower(
      { '@expr/unbound_query': 'SELECT 1' },
      { timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.authored).toBe('SELECT 1');
    expect(sqlOf(lowered.node).sql).toBe('SELECT 1');
  });

  test('QueryObject form keeps sql and parameters, with the options lifted onto the context', () => {
    const lowered = lower(
      {
        '@expr/query': {
          sql: 'SELECT {p:Int}',
          parameters: { p: 7 },
          resolution: 'low',
          timerange: { transform: { shift: 'previous_period' } },
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.authored).toBe('SELECT {p:Int}');
    expect(sqlOf(lowered.node)).toEqual({ sql: 'SELECT {qp0:Int}', parameters: { qp0: 7 } });
    expect(lowered.context.resolution).toBe('low');
    expect(lowered.context.transform).toEqual({ shift: 'previous_period' });
  });

  test('a structured body has no authored source', () => {
    const lowered = lower(
      { '@expr/query': { from: 'spans' } },
      { timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.authored).toBeUndefined();
    expect(sqlOf(lowered.node).sql).toBe('SELECT * FROM spans');
  });

  test('structured form: timeseries prepends _time_bucket to group_by and orders the statement by it', () => {
    const lowered = lower(
      {
        '@expr/timeseries_query': {
          from: 'spans',
          select: { as: { latency: 'avg(Duration)' } },
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(sqlOf(lowered.node).sql).toBe(
      `SELECT ${TIME_BUCKET}, avg(Duration) AS latency FROM spans GROUP BY ${TIME_BUCKET} ORDER BY ${TIME_BUCKET}`,
    );
  });

  test('structured form: timeseries keeps dimensions differing only in a bound value', () => {
    // The dedup compares whole expressions, so two bucketings of the same SQL
    // text with different parameters stay two dimensions.
    const bucket = (minutes: number) => ({
      sql: 'toStartOfInterval(Timestamp, INTERVAL {n:UInt8} MINUTE)',
      parameters: { n: minutes },
    });
    const lowered = lower(
      {
        '@expr/timeseries_query': {
          from: 'spans',
          select: { as: { latency: 'avg(Duration)' } },
          group_by: [bucket(5), bucket(15)],
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(selectBody(lowered.node).group_by?.elements).toHaveLength(3);
  });

  test('structured form: timeseries _time_bucket prepend is idempotent', () => {
    const lowered = lower(
      {
        '@expr/timeseries_query': {
          from: 'spans',
          select: { as: { latency: 'avg(Duration)' } },
          group_by: [TIME_BUCKET, 'ServiceName'],
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(sqlOf(lowered.node).sql).toContain(`GROUP BY ${TIME_BUCKET}, ServiceName`);
  });

  test('structured form: lifts timerange.transform into context and off the query', () => {
    const lowered = lower(
      {
        '@expr/query': {
          from: 'spans',
          select: { as: { cnt: 'count(*)' } },
          timerange: { transform: { shift: 'previous_period' } },
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.transform).toEqual({ shift: 'previous_period' });
    expect(sqlOf(lowered.node).sql).toBe('SELECT count(*) AS cnt FROM spans');
  });

  test('structured form: non-timeseries leaves group_by alone', () => {
    const lowered = lower(
      {
        '@expr/query': {
          from: 'spans',
          group_by: ['ServiceName'],
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(sqlOf(lowered.node).sql).toBe('SELECT * FROM spans GROUP BY ServiceName');
  });

  test('structured form: carries a present limit and no phantom one', () => {
    const withLimit = lower(
      { '@expr/query': { from: 'spans', limit: 10 } },
      { timezone: 'UTC', roundTimerange: false },
    );
    expect(sqlOf(withLimit.node).sql).toBe('SELECT * FROM spans LIMIT 10');

    const noLimit = lower(
      { '@expr/query': { from: 'spans' } },
      { timezone: 'UTC', roundTimerange: false },
    );
    expect(sqlOf(noLimit.node).sql).toBe('SELECT * FROM spans');
  });
});

describe('lowerQueryExpression — nested levels', () => {
  test('a tagged query in from: becomes a nested level carrying its context', () => {
    const lowered = lower(
      {
        '@expr/query': {
          from: { query: { from: 'spans', select: 'ServiceName' } },
          select: 'ServiceName',
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    const from = selectBody(lowered.node).from;
    expect(contextOf(from)).toEqual({ timerange: RANGE, timezone: 'UTC' });
    expect(sqlOf(lowered.node).sql).toBe('SELECT ServiceName FROM (SELECT ServiceName FROM spans)');
  });

  test('a tagged query in with.cte becomes a nested level carrying its context', () => {
    const lowered = lower(
      {
        '@expr/query': {
          with: {
            recent: { cte: { query: { from: 'spans' } } },
          },
          from: 'recent',
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    const entry = selectBody(lowered.node).with?.entries.find(
      (candidate) => candidate.kind === 'cte' && candidate.body.name.body === 'recent',
    );
    expect(
      contextOf(entry !== undefined && entry.kind === 'cte' ? entry.body.body : undefined),
    ).toEqual({
      timerange: RANGE,
      timezone: 'UTC',
    });
    expect(sqlOf(lowered.node).sql).toBe(
      'WITH recent AS (SELECT * FROM spans) SELECT * FROM recent',
    );
  });

  test('a materialized tagged query in with.cte keeps AS MATERIALIZED', () => {
    const lowered = lower(
      {
        '@expr/query': {
          with: { recent: { cte: { query: { from: 'spans' } }, materialized: true } },
          from: 'recent',
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(sqlOf(lowered.node).sql).toBe(
      'WITH recent AS MATERIALIZED (SELECT * FROM spans) SELECT * FROM recent',
    );
  });

  test('children inherit timerange from the outer context', () => {
    const lowered = lower(
      {
        '@expr/query': {
          from: { range_query: { from: 'spans' } },
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(contextOf(selectBody(lowered.node).from)?.timerange).toEqual(RANGE);
  });

  test('a child timeseries keeps its own resolution distinct from the parent', () => {
    const lowered = lower(
      {
        '@expr/query': {
          from: {
            timeseries_query: { from: 'spans', resolution: 'low' },
          },
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(contextOf(selectBody(lowered.node).from)?.resolution).toBe('low');
    expect(lowered.context.resolution).toBeUndefined();
  });

  test('a child unbound_query carries its own explicit timerange', () => {
    const lowered = lower(
      {
        '@expr/query': {
          from: {
            unbound_query: {
              sql: 'SELECT 1',
              timerange: { start: 500, end: 1500 },
            },
          },
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(contextOf(selectBody(lowered.node).from)?.timerange).toEqual({
      start: 500,
      end: 1500,
    });
    expect(lowered.context.timerange).toEqual(RANGE);
  });

  test('lowers siblings: tagged queries in both from: and with.cte', () => {
    const lowered = lower(
      {
        '@expr/query': {
          with: { src: { cte: { query: { from: 'spans' } } } },
          from: { query: { from: 'src' } },
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(sqlOf(lowered.node).sql).toBe(
      'WITH src AS (SELECT * FROM spans) SELECT * FROM (SELECT * FROM src)',
    );
  });

  test('keeps CSE entries in with: as written', () => {
    const lowered = lower(
      {
        '@expr/query': {
          with: { total: { cse: 'sumIf(Value, x = 1)' } },
          from: 'm',
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    expect(sqlOf(lowered.node).sql).toBe('WITH sumIf(Value, x = 1) AS total SELECT * FROM m');
  });

  test('a nested range_query without an outer timerange still throws', () => {
    expect(() =>
      lower(
        { '@expr/query': { from: { range_query: { from: 'spans' } } } },
        { timezone: 'UTC', roundTimerange: false },
      ),
    ).toThrow(/requires TimerangeContext/);
  });
});

describe('lowerQueryExpression — union levels', () => {
  const ambient = { timerange: RANGE, timezone: 'UTC' as const, roundTimerange: false };

  /** The arms of a set-operation node, left to right. */
  function arms(input: QueryNode): QueryNode[] {
    const node = invocationRoot(input);
    if (!(node.kind === 'set_operation')) {
      throw new Error('expected a set operation');
    }
    const { left, right } = node.body;
    return [...(left.kind === 'set_operation' ? arms(left) : [left]), right];
  }

  test('each tagged arm is a nested level carrying its own context', () => {
    const lowered = lower(
      {
        '@expr/query': {
          union_all: [
            { query: { from: 'spans', select: { as: { n: 'count()' } } } },
            {
              query: {
                from: 'spans',
                select: { as: { n: 'count()' } },
                timerange: { transform: { shift: 'previous_period' } },
              },
            },
          ],
        },
      },
      ambient,
    );
    expect(lowered.context).toEqual({ timerange: RANGE, timezone: 'UTC' });
    expect(arms(lowered.node).map(contextOf)).toEqual([
      { timerange: RANGE, timezone: 'UTC' },
      { timerange: RANGE, timezone: 'UTC', transform: { shift: 'previous_period' } },
    ]);
    expect(sqlOf(lowered.node).sql).toBe(
      'SELECT count() AS n FROM spans UNION ALL SELECT count() AS n FROM spans',
    );
  });

  test('a table name or lifted expression arm contributes SELECT * over the relation', () => {
    const lowered = lower(
      { '@expr/query': { union_all: ['spans', '__inline_union_all_1'] } },
      ambient,
    );
    expect(sqlOf(lowered.node).sql).toBe(
      'SELECT * FROM spans UNION ALL SELECT * FROM __inline_union_all_1',
    );
  });

  test('a text arm is a level under SELECT *', () => {
    const lowered = lower(
      {
        '@expr/query': {
          union_all: [{ unbound_query: 'SELECT 1 AS n' }, { query: { from: 'b' } }],
        },
      },
      ambient,
    );
    const [raw] = arms(lowered.node);
    expect(
      raw!.kind === 'select' && raw.body.from !== undefined && contextOf(raw.body.from),
    ).toEqual({
      timezone: 'UTC',
    });
    expect(sqlOf(lowered.node).sql).toBe('SELECT * FROM (SELECT 1 AS n) UNION ALL SELECT * FROM b');
  });

  test('trailing clauses apply to the combined rows, and the root context sits beside the wrapper', () => {
    const lowered = lower(
      {
        '@expr/query': {
          union_all: [{ query: { from: 'a' } }, { query: { from: 'b' } }],
          order_by: { by: { n: 'DESC' } },
          limit: 10,
          resolution: 'low',
        },
      },
      ambient,
    );
    expect(contextOf(lowered.node)).toBeUndefined();
    expect(lowered.context).toEqual({
      timerange: RANGE,
      timezone: 'UTC',
      resolution: 'low',
      interval: { value: 1, unit: 'seconds' },
    });
    expect(sqlOf(lowered.node).sql).toBe(
      'SELECT * FROM (SELECT * FROM a UNION ALL SELECT * FROM b) ORDER BY n DESC LIMIT 10',
    );
  });

  test('a timeseries root buckets its timeseries arms', () => {
    const lowered = lower(
      {
        '@expr/timeseries_query': {
          union_all: [
            { timeseries_query: { from: 'a', select: { as: { n: 'count()' } } } },
            { timeseries_query: { from: 'b', select: { as: { n: 'count()' } } } },
          ],
        },
      },
      ambient,
    );
    expect(lowered.context.resolution).toBe('high');
    expect(sqlOf(lowered.node).sql).toBe(
      `SELECT ${TIME_BUCKET}, count() AS n FROM a GROUP BY ${TIME_BUCKET} UNION ALL SELECT ${TIME_BUCKET}, count() AS n FROM b GROUP BY ${TIME_BUCKET}`,
    );
  });

  test('a union level nests in a from slot like a select level', () => {
    const lowered = lower(
      {
        '@expr/query': {
          from: { query: { union_all: [{ query: { from: 'a' } }, { query: { from: 'b' } }] } },
          select: { as: { n: 'count()' } },
        },
      },
      ambient,
    );
    expect(contextOf(selectBody(lowered.node).from)).toEqual({ timerange: RANGE, timezone: 'UTC' });
    expect(sqlOf(lowered.node).sql).toBe(
      'SELECT count() AS n FROM (SELECT * FROM a UNION ALL SELECT * FROM b)',
    );
  });
});

describe('the lowered node under the view compile', () => {
  function makeRuntime(): {
    runtime: FrameRuntime;
    compileCalls: Array<{ query: QueryFragmentObject; node: QueryNode; context?: DBQueryContext }>;
  } {
    const compileCalls: Array<{
      query: QueryFragmentObject;
      node: QueryNode;
      context?: DBQueryContext;
    }> = [];
    const compileViewQuery = vi.fn((node: QueryNode, context?: DBQueryContext): CompiledQuery => {
      compileCalls.push({ query: testDialect.render(node), node, context });
      return compileMockNode(node);
    });
    const runtime = createMockFrameRuntime({ compileViewQuery });
    return { runtime, compileCalls };
  }

  test('compiles once, each nested level carrying its own context', () => {
    const { runtime, compileCalls } = makeRuntime();
    const lowered = lower(
      {
        '@expr/timeseries_query': {
          from: {
            timeseries_query: {
              from: 'spans',
              select: { as: { latency: 'avg(Duration)' } },
              resolution: 'low',
            },
          },
          select: 'latency',
          resolution: 'high',
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    const out = runtime.engine.plan(
      runtime.engine.compileStatement(runtime.frame.view, lowered.node, lowered.context),
      { closed: true },
    );
    // One compile under the outer context; the child level carries its own.
    expect(compileCalls).toHaveLength(1);
    expect(compileCalls[0]?.context).toMatchObject({ resolution: 'high' });
    expect(compileCalls[0]?.query.sql).toContain(
      `FROM (SELECT ${TIME_BUCKET}, avg(Duration) AS latency FROM spans GROUP BY ${TIME_BUCKET})`,
    );
    expect(nestedContexts(compileCalls[0]!.node)).toEqual([
      expect.objectContaining({ resolution: 'low' }),
    ]);
    expect(planSQL(out)).toContain('FROM spans');
  });

  test('inlines a nested level as a CTE body', () => {
    const { runtime } = makeRuntime();
    const lowered = lower(
      {
        '@expr/query': {
          with: {
            recent: { cte: { query: { from: 'spans', where: 'Timestamp > now() - 60' } } },
          },
          from: 'recent',
        },
      },
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
    );
    const sql = planSQL(
      runtime.engine.plan(
        runtime.engine.compileStatement(runtime.frame.view, lowered.node, lowered.context),
        { closed: true },
      ),
    );
    expect(sql).toContain('recent AS (');
    expect(sql).toContain('FROM spans WHERE Timestamp > now() - 60');
    expect(sql).toContain('FROM recent');
  });

  test('hands a nested child to the one compile as a level carrying its context', () => {
    // One compile sees the whole tree. The child is a select carrying its own
    // render context, which is what makes it a level: the compiler expands it
    // against its own context and the parent treats it as closed, so the
    // parent never re-emits view CTEs for names the child reads.
    const nodes: QueryNode[] = [];
    const runtime = createMockFrameRuntime({
      compileViewQuery: (node): CompiledQuery => {
        nodes.push(node);
        return compileMockNode(node);
      },
    });
    const lowered = lower(
      {
        '@expr/unbound_query': {
          from: { unbound_query: { from: 'spans', select: 'ServiceName' } },
          select: { as: { total: 'count()' } },
        },
      },
      { timezone: 'UTC', roundTimerange: false },
    );
    runtime.engine.plan(
      runtime.engine.compileStatement(runtime.frame.view, lowered.node, lowered.context),
      { closed: true },
    );
    expect(nodes).toHaveLength(1);
    const root = nodes[0] === undefined ? undefined : invocationRoot(nodes[0]);
    if (root === undefined || !(root.kind === 'select')) {
      throw new Error('expected the root to be a select node');
    }
    const child = innerNode(root.body.from!);
    expect(child.kind === 'select' && child.body.context).toEqual({ timezone: 'UTC' });
    expect(testDialect.render(child).sql).toBe('SELECT ServiceName FROM spans');
  });
});

describe('lowerQueryExpression — the context a node carries', () => {
  const WINDOW = { start: 0, end: HOUR };
  /** What `low` resolves to over `WINDOW`: 12 buckets of 5 minutes. */
  const LOW_INTERVAL = { value: 5, unit: 'minutes' };

  function buildNode(expr: AnyQueryExpression): QueryNode {
    return lower(expr, { timerange: WINDOW, timezone: 'UTC', roundTimerange: false }).node;
  }

  test('a nested timeseries in from: seals with its own window and bucket width', () => {
    const node = buildNode({
      '@expr/query': {
        from: {
          timeseries_query: { from: 'spans', select: { as: { n: 'count()' } }, resolution: 'low' },
        },
        select: 'n',
      },
    });
    expect(contextOf(selectBody(node).from)).toEqual({
      timerange: WINDOW,
      resolution: 'low',
      timezone: 'UTC',
      interval: LOW_INTERVAL,
    });
  });

  test('a join target seals with the context its own level compiled under', () => {
    const node = buildNode({
      '@expr/query': {
        from: 'spans',
        left_join: {
          from: { unbound_query: { sql: 'SELECT 1', timerange: { start: 500, end: 1500 } } },
          as: 'prior',
          on: 'spans.id = prior.id',
        },
        select: 'n',
      },
    });
    // An `@expr/unbound_query` takes its window from its own input, so the
    // stamp is that window and not the enclosing one.
    const from = selectBody(node).from;
    const target =
      from !== undefined && from.kind === 'join' && 'left' in from.body
        ? from.body.left.right
        : undefined;
    expect(contextOf(target)).toEqual({
      timerange: { start: 500, end: 1500 },
      timezone: 'UTC',
    });
  });

  test('a CTE body seals with its own context', () => {
    const node = buildNode({
      '@expr/query': {
        with: {
          recent: { cte: { timeseries_query: { from: 'spans', resolution: 'low' } } },
        },
        from: 'recent',
      },
    });
    const entry = selectBody(node).with?.entries.find(
      (candidate) => candidate.kind === 'cte' && candidate.body.name.body === 'recent',
    );
    expect(
      contextOf(entry !== undefined && entry.kind === 'cte' ? entry.body.body : undefined),
    ).toEqual({
      timerange: WINDOW,
      resolution: 'low',
      timezone: 'UTC',
      interval: LOW_INTERVAL,
    });
  });

  test.each(['SELECT 1 AS n', 'spans AS s', '{source:Identifier} FINAL'])(
    'rejects from text %s because it is neither a table name nor a table function call',
    (from) => {
      expect(() => buildNode({ '@expr/query': { from, select: 'n' } })).toThrow(
        new TableExpressionTextError(from),
      );
    },
  );

  test.each(['default.spans', '{source:Identifier}', 'numbers({n:UInt64})'])(
    'accepts from text %s as written',
    (from) => {
      expect(selectBody(buildNode({ '@expr/query': { from, select: 'n' } })).from).toEqual(
        q.cached.syntax.relation(from),
      );
    },
  );

  test('a `{ table_function }` in from: lowers to a table function node', () => {
    const node = buildNode({
      '@expr/query': {
        from: { table_function: { name: 'numbers', arguments: ['10'] } },
        select: 'number',
      },
    });
    expect(selectBody(node).from?.kind).toBe('table_function');
    expect(sqlOf(node).sql).toBe('SELECT number FROM numbers(10)');
  });

  test('a raw-SQL body lowers to its interned statement, with its context beside it', () => {
    const expr: AnyQueryExpression = {
      '@expr/timeseries_query': { sql: 'SELECT 1', resolution: 'low' },
    };
    const lowered = lower(
      expr,
      { timerange: WINDOW, timezone: 'UTC', roundTimerange: false },
      definedQueryOf(expr),
    );
    expect(lowered.node).toBe(testInterning.cached.syntax.statement('SELECT 1'));
    expect(lowered.context).toEqual({
      timerange: WINDOW,
      resolution: 'low',
      timezone: 'UTC',
      interval: LOW_INTERVAL,
    });
  });

  test('a structured statement root carries no context, and its context sits beside it', () => {
    const lowered = lower(
      {
        '@expr/timeseries_query': {
          from: 'spans',
          select: { as: { n: 'count()' } },
          resolution: 'low',
        },
      },
      { timerange: WINDOW, timezone: 'UTC', roundTimerange: false },
    );
    expect({ node: contextOf(lowered.node), context: lowered.context }).toEqual({
      node: undefined,
      context: { timerange: WINDOW, resolution: 'low', timezone: 'UTC', interval: LOW_INTERVAL },
    });
  });

  test('the semantic render hands every nested level the context its own node carries', () => {
    // `QueryPlan.semantic` renders the tree as it is, so each nested level's
    // context is the one its node carries, and the root carries none.
    const rendered: QueryNode[] = [];
    const runtime = createMockFrameRuntime({
      engine: {
        render: (node, options) => {
          rendered.push(node);
          return testDialect.render(node, options);
        },
      },
    });
    const lowered = lower(
      {
        '@expr/query': {
          from: {
            timeseries_query: {
              from: 'spans',
              select: { as: { n: 'count()' } },
              resolution: 'low',
            },
          },
          select: 'n',
        },
      },
      { timerange: WINDOW, timezone: 'UTC', roundTimerange: false },
    );
    runtime.engine
      .plan(runtime.engine.compileStatement(runtime.frame.view, lowered.node, lowered.context), {
        closed: true,
      })
      .semantic(lowered.node, {});

    expect(rendered).toHaveLength(1);
    const root = rendered[0]!;
    expect(contextOf(root)).toBeUndefined();
    expect(contextOf(selectBody(root).from)).toEqual({
      timerange: WINDOW,
      resolution: 'low',
      timezone: 'UTC',
      interval: LOW_INTERVAL,
    });
  });

  test('a stamped context copies the window and the width it was built from', () => {
    // Same contract as the `TimeContext` stamp: a node outlives the
    // `DBQueryContext` it was built from.
    const node = buildNode({
      '@expr/query': {
        from: { timeseries_query: { from: 'spans', select: 'n', resolution: 'low' } },
        select: 'n',
      },
    });
    const context = contextOf(selectBody(node).from);
    expect(context?.timerange).not.toBe(WINDOW);
    expect(context).toMatchObject({ timerange: WINDOW, interval: LOW_INTERVAL });
  });

  test('a level with no window still carries the timezone it runs in', () => {
    const node = lower(
      { '@expr/unbound_query': { from: { unbound_query: { from: 'spans' } } } },
      { timezone: 'UTC', roundTimerange: false },
    ).node;
    expect(contextOf(selectBody(node).from)).toEqual({ timezone: 'UTC' });
  });
});

describe('lowerQueryExpression — statement settings', () => {
  test.each([
    '@expr/query',
    '@expr/range_query',
    '@expr/timeseries_query',
    '@expr/unbound_query',
  ] as const)('%s carries SQL settings separately from the query node', (tag) => {
    const settings = { clickhouse: { join_use_nulls: 1 }, duckdb: { threads: 2 } };
    const body = { sql: 'SELECT 1 AS n', settings };
    const inputs: Record<typeof tag, AnyQueryExpression> = {
      '@expr/query': { '@expr/query': body },
      '@expr/range_query': { '@expr/range_query': body },
      '@expr/timeseries_query': { '@expr/timeseries_query': body },
      '@expr/unbound_query': { '@expr/unbound_query': body },
    };
    const input = inputs[tag];
    const lowered = lower(input, { timerange: RANGE, timezone: 'UTC', roundTimerange: false });
    expect(lowered.settings).toEqual(settings);
    expect(sqlOf(lowered.node).sql).toBe('SELECT 1 AS n');
  });

  test('normalizes root settings without mutating the authored object', () => {
    const settings = { clickhouse: { join_use_nulls: true, max_threads: 2 } };
    const lowered = lower(
      { '@expr/query': { from: { query: 'SELECT 1 AS n' }, settings } },
      { timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.settings).toEqual({ clickhouse: { join_use_nulls: 1, max_threads: 2 } });
    expect(settings).toEqual({ clickhouse: { join_use_nulls: true, max_threads: 2 } });
    expect(sqlOf(lowered.node).sql).not.toContain('settings');
  });

  test.each([
    { settings: { clickhouse: { join_use_nulls: 1 } } },
    { timeout: { ms: 100, on_timeout: 'reject' } },
    { all_columns: true },
  ])('rejects authored subquery execution options at runtime: %j', (options) => {
    const nested = { query: { from: 'src', ...options } };
    expect(() =>
      lower({ '@expr/query': { from: nested } }, { timezone: 'UTC', roundTimerange: false }),
    ).toThrow(SubquerySettingsError);
  });
});

describe('lowerQueryExpression — time range rounding', () => {
  const ROUNDED_NOW = Date.UTC(2026, 8, 18, 10, 7, 23, 456);
  const AMBIENT = { start: ROUNDED_NOW - 15 * MINUTE, end: ROUNDED_NOW };
  const EXPANDED = {
    start: Date.UTC(2026, 8, 18, 9, 52, 20),
    end: Date.UTC(2026, 8, 18, 10, 7, 30),
  };

  test('every level expands the ambient window to the bucket grid', () => {
    const lowered = lower(
      {
        '@expr/timeseries_query': {
          from: { query: { from: 'spans', select: 'ServiceName' } },
          select: 'ServiceName',
        },
      },
      { timerange: AMBIENT, timezone: 'UTC', roundTimerange: true },
    );
    expect({
      root: lowered.context.timerange,
      selectedEnd: lowered.context.selectedEnd,
      interval: lowered.context.interval,
      nested: contextOf(selectBody(lowered.node).from)?.timerange,
      nestedSelectedEnd: contextOf(selectBody(lowered.node).from)?.selectedEnd,
    }).toEqual({
      root: EXPANDED,
      selectedEnd: ROUNDED_NOW,
      interval: { value: 10, unit: 'seconds' },
      nested: EXPANDED,
      nestedSelectedEnd: ROUNDED_NOW,
    });
  });

  test('the bucket width comes from the selected window, so the rounded start is a bucket start', () => {
    // 48 minutes has 30 s buckets. Rounded to 30 s the window is long enough for
    // 1 m buckets, which would leave its first bucket half queried.
    const end = Date.UTC(2026, 8, 26, 12, 7, 31);
    const lowered = lower(
      { '@expr/timeseries_query': { from: 'spans', select: 'count()' } },
      { timerange: { start: end - 48 * MINUTE, end }, timezone: 'UTC', roundTimerange: true },
    );
    expect({
      start: new Date(lowered.context.timerange!.start).toISOString(),
      interval: lowered.context.interval,
    }).toEqual({ start: '2026-09-26T11:19:30.000Z', interval: { value: 30, unit: 'seconds' } });
  });

  test("an @expr/unbound_query's own window is expanded", () => {
    const lowered = lower(
      { '@expr/unbound_query': { sql: 'SELECT 1', timerange: { start: 'now-15m' } } },
      { now: ROUNDED_NOW, timezone: 'UTC', roundTimerange: true },
    );
    expect(lowered.context.timerange).toEqual(EXPANDED);
  });

  test('a window is left as given when rounding is off', () => {
    const lowered = lower(
      { '@expr/query': 'SELECT 1' },
      { timerange: AMBIENT, timezone: 'UTC', roundTimerange: false },
    );
    expect(lowered.context.timerange).toEqual(AMBIENT);
  });
});

describe('lowerQueryExpression — one lowering per expression', () => {
  const expr: AnyQueryExpression = {
    '@expr/query': {
      from: {
        query: {
          from: 'spans',
          select: 'ServiceName',
          timerange: { transform: { shift: 'previous_period' } },
        },
      },
      select: 'ServiceName',
    },
  };
  const later = { start: 3_000, end: 4_000 };

  test('each call binds its contexts over level bodies lowered once', () => {
    const query = authoredQueryOf(expr);
    const first = lower(expr, { timerange: RANGE, timezone: 'UTC', roundTimerange: false }, query);
    const second = lower(expr, { timerange: later, timezone: 'UTC', roundTimerange: false }, query);
    const nestedBody = (node: QueryNode) => selectBody(innerNode(selectBody(node).from!));
    expect({
      root: second.context,
      nested: nestedContexts(second.node),
      sql: sqlOf(second.node).sql,
    }).toEqual({
      root: { timerange: later, timezone: 'UTC' },
      nested: [{ timerange: later, timezone: 'UTC', transform: { shift: 'previous_period' } }],
      sql: sqlOf(first.node).sql,
    });
    expect(selectBody(second.node).items).toBe(selectBody(first.node).items);
    expect(nestedBody(second.node).items).toBe(nestedBody(first.node).items);
  });

  test('a text level binds its context over the parse of its interned statement', () => {
    const text: AnyQueryExpression = {
      '@expr/query': { from: { query: 'SELECT ServiceName FROM spans' }, select: 'ServiceName' },
    };
    const query = authoredQueryOf(text);
    const first = lower(text, { timerange: RANGE, timezone: 'UTC', roundTimerange: false }, query);
    const second = lower(text, { timerange: later, timezone: 'UTC', roundTimerange: false }, query);
    const parsed = testDialect.parseOrRaw(
      q.uncached,
      'SELECT ServiceName FROM spans',
    ) as QuerySelectNode;
    expect({
      contexts: [contextOf(selectBody(first.node).from), contextOf(selectBody(second.node).from)],
      sql: sqlOf(first.node).sql,
    }).toEqual({
      contexts: [
        { timerange: RANGE, timezone: 'UTC' },
        { timerange: later, timezone: 'UTC' },
      ],
      sql: sqlOf(second.node).sql,
    });
    expect(selectBody(innerNode(selectBody(second.node).from!)).items).toBe(
      selectBody(innerNode(selectBody(first.node).from!)).items,
    );
    expect(selectBody(innerNode(selectBody(first.node).from!)).items).toEqual(parsed.body.items);
  });

  test('a text expression lowers to its interned statement', () => {
    const sql = 'SELECT ServiceName FROM spans WHERE Duration > 5';
    const text: AnyQueryExpression = { '@expr/query': sql };
    const structured: AnyQueryExpression = { '@expr/query': { sql, resolution: 'high' } };
    const first = lower(text, { timezone: 'UTC', roundTimerange: false }, definedQueryOf(text));
    const second = lower(
      structured,
      { timerange: RANGE, timezone: 'UTC', roundTimerange: false },
      definedQueryOf(structured),
    );
    expect({
      authored: [first.authored, second.authored],
      contexts: [first.context, second.context],
      shared: second.node === first.node,
    }).toEqual({
      authored: [sql, sql],
      contexts: [{ timezone: 'UTC' }, expect.objectContaining({ timerange: RANGE })],
      shared: true,
    });
  });

  test('an expression recreated with the same text and shape lowers to the same bodies', () => {
    const build = (): AnyQueryExpression => ({
      '@expr/query': { from: { query: 'SELECT ServiceName FROM spans' }, select: 'ServiceName' },
    });
    const ambient = { timezone: 'UTC', roundTimerange: false } as const;
    const first = lower(build(), ambient, definedQueryOf(build()));
    const second = lower(build(), ambient, definedQueryOf(build()));
    expect(selectBody(innerNode(selectBody(second.node).from!)).items).toBe(
      selectBody(innerNode(selectBody(first.node).from!)).items,
    );
  });
});

describe('lowerQueryExpression — @expr/* values in clauses', () => {
  const ambient = { timerange: RANGE, timezone: 'UTC', roundTimerange: false } as const;
  const VALUE = { '@expr/state': 'value' };

  /**
   * Lowers `query(VALUE)`, whose clause holds {@link VALUE}, for each of
   * `values`, and expects the bound invocations to share one prepared body and
   * to render the SQL of `query(value)`, the expression with the value written
   * in its clause.
   */
  function expectShared(query: (value: unknown) => object, values: readonly unknown[]): void {
    const authored = authoredQueryOf(query(VALUE) as AnyQueryExpression);
    const lowered = values.map(
      (value) => authored.lower(authored.walk.reconstruct([value]), ambient, testDialect).node,
    );
    const prepared = lowered.map(preparedOf);
    expect({
      shared: prepared.every((body) => body !== undefined && body === prepared[0]),
      sql: lowered.map((node) => sqlOf(node).sql),
    }).toEqual({
      shared: true,
      sql: values.map(
        (value) => sqlOf(lower(query(value) as AnyQueryExpression, ambient).node).sql,
      ),
    });
  }

  test('a select value binds a slot of one template', () => {
    expectShared(
      (select) => ({
        '@expr/query': { from: 'spans', select, group_by: 'ServiceName' },
      }),
      ['count() AS n', [{ as: { n: 'count()', d: 'max(Duration)' } }]],
    );
  });

  test('a value nested in a select item binds the clause', () => {
    expectShared(
      (value) => ({
        '@expr/query': { from: 'spans', select: [{ as: { Value: value } }] },
      }),
      ['Tokens', 'Cost'],
    );
  });

  test('a where value binds a slot of one template', () => {
    expectShared(
      (where) => ({ '@expr/query': { from: 'spans', select: 'ServiceName', where } }),
      ["State = 'failing'", { sql: 'Duration > {min:UInt64}', parameters: { min: 5 } }],
    );
  });

  test('a where value that resolves to a node or to text binds the same slot', () => {
    expectShared(
      (where) => ({ '@expr/query': { from: 'spans', select: 'ServiceName', where } }),
      [q.cached.syntax.expression('Duration > 5'), 'IsFailed'],
    );
  });

  test('a group_by value binds the select and group_by slots, with dimensions prepended', () => {
    expectShared(
      (groupBy) => ({
        '@expr/timeseries_query': {
          from: 'spans',
          select: [{ as: { n: 'count()' } }],
          group_by: groupBy,
        },
      }),
      ['ServiceName', ['ServiceName', 'SpanKind']],
    );
  });

  test('a group_by value that resolves to grouping sets lowers a grouping label in the select', () => {
    expectShared(
      (groupBy) => ({
        '@expr/query': {
          from: 'spans',
          select: [{ as: { Level: { grouping: {} }, n: 'count()' } }],
          group_by: groupBy,
        },
      }),
      [
        { grouping_sets: { Service: ['ServiceName'], All: [] } },
        { grouping_sets: { Kind: ['SpanKind'], All: [] } },
      ],
    );
  });

  test('an order_by value binds a slot of one template', () => {
    expectShared(
      (orderBy) => ({
        '@expr/query': { from: 'spans', select: 'ServiceName', order_by: orderBy },
      }),
      [{ by: { Timestamp: 'desc' } }, { by: { ServiceName: 'asc', Timestamp: 'desc' } }],
    );
  });

  test('a limit value binds a slot of one template', () => {
    expectShared(
      (limit) => ({ '@expr/query': { from: 'spans', select: 'ServiceName', limit } }),
      [10, 25],
    );
  });

  test('a limit value with an offset, zero included, binds the fetch and offset slots', () => {
    expectShared(
      (limit) => ({ '@expr/query': { from: 'spans', select: 'ServiceName', limit } }),
      [{ limit: 20, offset: 0 }, [20, 40]],
    );
  });

  test('a value in a nested level binds a slot of the nested level', () => {
    expectShared(
      (where) => ({
        '@expr/query': {
          from: { query: { from: 'spans', select: 'ServiceName', where } },
          select: 'ServiceName',
        },
      }),
      ['IsFailed', 'NOT IsFailed'],
    );
  });

  test('a value on a union level binds the clause of the SELECT * over the arms', () => {
    const arms = [{ query: 'SELECT a FROM x' }, { query: 'SELECT a FROM y' }];
    expectShared(
      (orderBy) => ({ '@expr/query': { union_all: arms, order_by: orderBy } }),
      [{ by: { a: 'asc' } }, { by: { a: 'desc' } }],
    );
  });

  test('a value that leaves its clause out binds a template without the slot', () => {
    const query = authoredQueryOf({
      '@expr/query': { from: 'spans', select: 'ServiceName', where: VALUE },
    } as AnyQueryExpression);
    const [filtered, unfiltered, refiltered] = ['IsFailed', '', 'NOT IsFailed'].map(
      (where) => query.lower(query.walk.reconstruct([where]), ambient, testDialect).node,
    );
    expect({
      sql: sqlOf(unfiltered!).sql,
      filteredShare: preparedOf(refiltered!) === preparedOf(filtered!),
      unfilteredShares: preparedOf(unfiltered!) === preparedOf(filtered!),
    }).toEqual({
      sql: sqlOf(lower({ '@expr/query': { from: 'spans', select: 'ServiceName' } }, ambient).node)
        .sql,
      filteredShare: true,
      unfilteredShares: false,
    });
  });
});

describe('lowerAuthoredRelation', () => {
  const ambient: QueryAmbientContext = {
    timezone: 'UTC',
    roundTimerange: false,
    timerange: { start: 0, end: 60_000 },
  };
  const tagged = {
    query: {
      from: { query: { from: { '@expr/literal': 'rows' }, select: ['a'] } },
      select: ['a'],
      timerange: { transform: { shift: '1h' } },
    },
  } as never;

  test('lowers a sub-query once and binds each level context as a structured query does', () => {
    const relation = lowerAuthoredRelation(
      tagged,
      loweringForms(testDialect),
      testInterning.cached,
    )!;
    const structured = lower({ '@expr/query': { from: tagged, select: ['a'] } } as never, ambient);
    const query = new StructuredNodeQueryNode({
      levels: [
        { tag: 'query', options: {}, parent: null },
        ...relation.levels.map((level) => ({
          ...level,
          parent: level.parent === null ? 0 : level.parent + 1,
        })),
      ],
      tables: relation.tables,
      statement: ([context, ...nested]) =>
        q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.ident('a'))],
          from: relation.bind(nested),
          ...(context !== undefined && { context }),
        }),
    });
    const lowered = lowerNodeQuery(query, ambient, testDialect);
    const { levels: _levels, ...root } = lowered.context;
    expect({
      sql: sqlOf(lowered.node).sql,
      levels: relation.levels.map(({ parent }) => parent),
      tables: relation.tables.map(([id]) => id),
      root,
      // The statement root of a structured query carries no context of its own.
      nested: levelsOf(lowered.node)
        .slice(1)
        .map((level) => runLevelContext(lowered, levelContext(level))),
    }).toEqual({
      sql: sqlOf(structured.node).sql,
      levels: [null, 0],
      tables: ['__inline_from_from_from'],
      root: structured.context,
      nested: levelsOf(structured.node).slice(1).map(levelContext),
    });
  });

  test('returns null for a SQL text level or an expression in a value position', () => {
    expect({
      text: lowerAuthoredRelation(
        { query: { from: { query: 'SELECT 1' }, select: ['a'] } } as never,
        loweringForms(testDialect),
        testInterning.cached,
      ),
      value: lowerAuthoredRelation(
        { query: { from: 'rows', select: { '@expr/literal': ['a'] } } } as never,
        loweringForms(testDialect),
        testInterning.cached,
      ),
    }).toEqual({ text: null, value: null });
  });
});

describe('lowerSelectClauses', () => {
  test('a timeseries level groups by the bucket first and selects every missing dimension', () => {
    const body = lowerSelectClauses(
      StructuredTimeseriesQueryNode,
      {
        select: [{ as: { v: 'count()' } }],
        group_by: ['Host'],
      },
      testInterning.cached,
    );
    expect(
      sqlOf(q.uncached.select({ ...body, from: q.uncached.syntax.relation('t') })).sql,
    ).toMatchInlineSnapshot(
      `"SELECT _time_bucket, Host, count() AS v FROM t GROUP BY _time_bucket, Host"`,
    );
  });
});

/** The select levels of `node` in pre-order, following each `from`. */
function levelsOf(input: QueryNode): QuerySelectNode[] {
  const node = invocationRoot(input);
  if (node.kind !== 'select') {
    return [];
  }
  const from = node.body.from;
  return [node, ...(from === undefined ? [] : levelsOf(from))];
}

describe('constructions of a second build', () => {
  /** A query composed on each render from a nested authored level. */
  const blockQuery = (): AnyQueryExpression => ({
    '@expr/timeseries_query': {
      from: {
        query: {
          from: 'otel_logs',
          select: ['ServiceName', { as: { severity: 'lower(SeverityText)' } }],
          where: "SeverityText != ''",
        },
      },
      select: [{ as: { count: 'count()' } }],
      group_by: ['ServiceName', { identifier: 'severity' }],
      order_by: { by: { count: 'desc' } },
      limit: 10,
    },
  });

  test('a query composed again with another window binds the lowering its owner holds', () => {
    // The composer holds the authored query of its first composition. The
    // invocation binds the two level contexts without building its root.
    const expr = blockQuery();
    const query = authoredQueryOf(expr);
    expect(
      secondBuildConstructions((run) =>
        lower(
          expr,
          {
            timerange: { start: run * 60_000, end: (run + 1) * 60_000 },
            timezone: 'UTC',
            roundTimerange: false,
          },
          query,
        ),
      ),
    ).toEqual(['invocation uncached constructions=1 distinct=1']);
  });

  test('a structured query of one level lowered again with another window builds no node', () => {
    const expr: AnyQueryExpression = {
      '@expr/timeseries_query': {
        from: 'otel_logs',
        select: [{ as: { count: 'count()' } }],
        group_by: ['ServiceName'],
      },
    };
    const query = authoredQueryOf(expr);
    expect(
      secondBuildConstructions((run) =>
        lower(
          expr,
          {
            timerange: { start: run * 60_000, end: (run + 1) * 60_000 },
            timezone: 'UTC',
            roundTimerange: false,
          },
          query,
        ),
      ),
    ).toEqual([]);
  });

  test('a text query lowered again with another window builds no node', () => {
    const expr: AnyQueryExpression = {
      '@expr/timeseries_query': {
        sql: 'SELECT _time_bucket, count() AS n FROM otel_logs GROUP BY _time_bucket',
        resolution: 'low',
      },
    };
    const query = definedQueryOf(expr);
    expect(
      secondBuildConstructions((run) =>
        lower(
          expr,
          {
            timerange: { start: run * 60_000, end: (run + 1) * 60_000 },
            timezone: 'UTC',
            roundTimerange: false,
          },
          query,
        ),
      ),
    ).toEqual([]);
  });

  test('select clauses with a run value build only the nodes over that value', () => {
    expect(
      secondBuildConstructions((run) =>
        lowerSelectClauses(
          StructuredRangeQueryNode,
          {
            // A run value that no cached constructor built, so the probe misses.
            select: ['ServiceName', { as: { run: q.uncached.number(1_000_003 + run) } }],
            where: "SeverityText != ''",
            group_by: ['ServiceName'],
          },
          testInterning.cached,
        ),
      ),
    ).toEqual([
      'aliased_select_item bypass constructions=1 distinct=1',
      'literal uncached constructions=1 distinct=1',
      'select bypass constructions=1 distinct=1',
      'select_item bypass constructions=1 distinct=1',
    ]);
  });
});

describe('compile of a recomposed query', () => {
  test('compiles the lowering its owner holds to one SQL text under every run', () => {
    const compile = compileOverView(
      parameterizedViewOf({
        otel_logs: {
          table: 'otel_logs',
          timestamp: q.cached.syntax.expression('Timestamp'),
          scalars: new Map([['ServiceName', { title: 'Service', expression: 'ServiceName' }]]),
        },
      }),
    );
    const expr: AnyQueryExpression = {
      '@expr/timeseries_query': {
        from: 'otel_logs',
        select: [{ as: { count: 'count()' } }],
        group_by: ['ServiceName'],
      },
    };
    // The composer holds the authored query of its first composition.
    const query = authoredQueryOf(expr);
    const build = (run: number) => {
      const lowered = lower(
        expr,
        {
          timerange: { start: run * 60_000, end: (run + 1) * 60_000 },
          timezone: 'UTC',
          roundTimerange: false,
        },
        query,
      );
      return compile(lowered.node, lowered.context);
    };
    const [first, second] = [build(0), build(1)];
    expect({
      sql: sqlOf(second.node).sql === sqlOf(first.node).sql,
      windows: [first.parameters['_window_start'], second.parameters['_window_start']],
    }).toEqual({ sql: true, windows: [0, 60_000] });
  });
});

describe('compile of a text query', () => {
  const view = parameterizedViewOf({
    otel_logs: {
      table: 'otel_logs',
      timestamp: q.cached.syntax.expression('Timestamp'),
      scalars: new Map([['ServiceName', { title: 'Service', expression: 'ServiceName' }]]),
    },
  });
  const ambient = {
    timerange: { start: 0, end: HOUR },
    timezone: 'UTC',
    roundTimerange: false,
  } as const;

  /** The compiled SQL of `expr`, its root context, and its semantic render with levels. */
  function compiled(expr: AnyQueryExpression) {
    const runtime = createMockFrameRuntime({ view, engine: { compile: COMPILE_AGAINST_VIEW } });
    const lowered = lower(expr, ambient);
    const plan = runtime.engine.plan(
      runtime.engine.compileStatement(runtime.frame.view, lowered.node, lowered.context),
      { closed: true },
    );
    return {
      key: planSQL(plan),
      context: lowered.context,
      semantic: plan.semantic(lowered.node, {}, { levels: true }),
    };
  }

  test('a timeseries text query', () => {
    expect(
      compiled({
        '@expr/timeseries_query': {
          sql: "SELECT _time_bucket, count() AS n FROM otel_logs WHERE ServiceName = 'api' GROUP BY _time_bucket",
          resolution: 'low',
        },
      }),
    ).toMatchInlineSnapshot(`
      {
        "context": {
          "interval": {
            "unit": "minutes",
            "value": 5,
          },
          "resolution": "low",
          "timerange": {
            "end": 3600000,
            "start": 0,
          },
          "timezone": "UTC",
        },
        "key": "WITH otel_logs AS (SELECT Timestamp, ServiceName AS ServiceName, toDateTime64(toStartOfInterval(Timestamp, INTERVAL {qp0:UInt32} MINUTE, 'UTC'), 3, 'UTC') AS _time_bucket FROM otel_logs WHERE Timestamp >= fromUnixTimestamp64Milli({qp1:Int64}) AND Timestamp < fromUnixTimestamp64Milli({qp2:Int64})) SELECT * FROM (SELECT _time_bucket, count() AS n FROM otel_logs WHERE ServiceName = 'api' GROUP BY _time_bucket)",
        "semantic": {
          "inlined": "SELECT _time_bucket, count() AS n FROM otel_logs WHERE ServiceName = 'api' GROUP BY _time_bucket",
          "parameterized": "SELECT _time_bucket, count() AS n FROM otel_logs WHERE ServiceName = 'api' GROUP BY _time_bucket",
        },
      }
    `);
  });

  test('a text query without a window', () => {
    expect(compiled({ '@expr/unbound_query': 'SELECT ServiceName FROM otel_logs LIMIT 5' }))
      .toMatchInlineSnapshot(`
      {
        "context": {
          "timezone": "UTC",
        },
        "key": "WITH otel_logs AS (SELECT ServiceName AS ServiceName FROM otel_logs) SELECT * FROM (SELECT ServiceName FROM otel_logs LIMIT 5)",
        "semantic": {
          "inlined": "SELECT ServiceName FROM otel_logs LIMIT 5",
          "parameterized": "SELECT ServiceName FROM otel_logs LIMIT 5",
        },
      }
    `);
  });

  test('a VALUES text query', () => {
    expect(compiled({ '@expr/query': 'VALUES (1), (2)' })).toMatchInlineSnapshot(`
      {
        "context": {
          "timerange": {
            "end": 3600000,
            "start": 0,
          },
          "timezone": "UTC",
        },
        "key": "VALUES (1), (2)",
        "semantic": {
          "inlined": "VALUES (1), (2)",
          "parameterized": "VALUES (1), (2)",
        },
      }
    `);
  });

  test('lists the name of every lookup that the compile leaves without a value among the free placeholders of the lowered node', () => {
    const runtime = createMockFrameRuntime({ view, engine: { compile: COMPILE_AGAINST_VIEW } });
    const uncovered = (expr: AnyQueryExpression) => {
      const lowered = lower(expr, ambient);
      const plan = runtime.engine.plan(
        runtime.engine.compileStatement(runtime.frame.view, lowered.node, lowered.context),
        { closed: true },
      );
      const free = new Set(lowered.node.freePlaceholders(testDialect).map(({ name }) => name));
      return plan.holes.flatMap((hole, position) =>
        'lookup' in hole && plan.values[position] === undefined && !free.has(hole.lookup.name)
          ? [hole.lookup.name]
          : [],
      );
    };
    const expressions: AnyQueryExpression[] = [
      { '@expr/query': { sql: 'SELECT * FROM otel_logs WHERE ServiceName = {svc:String}' } },
      {
        '@expr/timeseries_query': {
          sql: 'SELECT _time_bucket, count() AS n FROM otel_logs WHERE ServiceName = {svc:String} GROUP BY _time_bucket',
          resolution: 'low',
        },
      },
      {
        '@expr/query': {
          from: {
            timeseries_query: {
              sql: 'SELECT _time_bucket, count() AS n FROM otel_logs WHERE ServiceName = {svc:String} GROUP BY _time_bucket',
              resolution: 'low',
            },
          },
          select: ['_time_bucket', 'n'],
          where: 'n > {floor:UInt64}',
        },
      },
      {
        '@expr/query': {
          with: {
            recent: {
              cte: { query: { sql: 'SELECT * FROM otel_logs WHERE ServiceName = {svc:String}' } },
            },
          },
          from: 'recent',
          select: 'count()',
          where: 'n < {rows:UInt32}',
        },
      },
    ];
    expect(expressions.map(uncovered)).toEqual(expressions.map(() => []));
  });

  test('a structured query over a nested text level', () => {
    expect(
      compiled({
        '@expr/query': {
          from: {
            timeseries_query: {
              sql: 'SELECT _time_bucket, count() AS n FROM otel_logs GROUP BY _time_bucket',
              resolution: 'low',
            },
          },
          select: ['_time_bucket', 'n'],
        },
      }),
    ).toMatchInlineSnapshot(`
      {
        "context": {
          "timerange": {
            "end": 3600000,
            "start": 0,
          },
          "timezone": "UTC",
        },
        "key": "SELECT _time_bucket, n FROM (WITH otel_logs AS (SELECT Timestamp, toDateTime64(toStartOfInterval(Timestamp, INTERVAL {qp0:UInt32} MINUTE, 'UTC'), 3, 'UTC') AS _time_bucket FROM otel_logs WHERE Timestamp >= fromUnixTimestamp64Milli({qp1:Int64}) AND Timestamp < fromUnixTimestamp64Milli({qp2:Int64})) SELECT * FROM (SELECT _time_bucket, count() AS n FROM otel_logs GROUP BY _time_bucket))",
        "semantic": {
          "inlined": "SELECT _time_bucket, n FROM (SELECT _time_bucket, count() AS n FROM otel_logs GROUP BY _time_bucket)",
          "levels": [
            {
              "context": {
                "interval": {
                  "unit": "minutes",
                  "value": 5,
                },
                "resolution": "low",
                "timerange": {
                  "end": 3600000,
                  "start": 0,
                },
                "timezone": "UTC",
              },
              "kind": "select",
              "offset": 29,
            },
          ],
          "parameterized": "SELECT _time_bucket, n FROM (SELECT _time_bucket, count() AS n FROM otel_logs GROUP BY _time_bucket)",
        },
      }
    `);
  });
});
