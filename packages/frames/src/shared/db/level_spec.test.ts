import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { invocationRoot } from '@noemata/sql/testing/invocation_root.ts';
import type { QueryExpressionNode, QueryNode } from '@noemata/sql/query_node.ts';
import type { Query, QueryObject } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import {
  buildView,
  scalarBinding,
  tableBinding,
  parameterizedViewOf,
} from '../testing/view_fixtures.ts';
import { compileInContext, rootSpec } from '../testing/compile_view.ts';
import {
  ParameterizedViewRelationNode,
  ParameterizedViewNode,
  type LoweredParameterizedViewNode,
} from '../view/model/parameterized_view_node.ts';
import { viewScope } from '../view/model/view_scope.ts';
import { secondBuildConstructions } from '../testing/second_build_constructions.ts';
import { relationLevelContext, viewRelation } from './lower_view_relation.ts';
import { LevelFilters } from './level_filters.ts';
import { LevelShape, ROOT_PLACEHOLDERS, windowValues } from './level_shape.ts';
import { levelParameters, levelSpec, OWN_TABLE_SPECS } from './level_spec.ts';
import {
  CLUSTER_NAME,
  DEPLOYMENT_NAME,
  TIME_BUCKET,
  TIME_END,
  TIME_GRAIN,
  TIME_INTERVAL,
  TIME_RANGE,
  TIME_START,
  TIMESTAMP,
} from './frame_runtime.ts';
import type { DBQueryContext } from './frame_runtime.ts';
import { LevelWindows } from './level_windows.ts';

/**
 * The spec of `view` under `context`, with its top-level scalars and each
 * table's row scalars rendered to SQL. A top-level scalar's placeholders read
 * as the values the spec binds for them.
 */
function contextSpec(view: LoweredParameterizedViewNode, context: DBQueryContext) {
  const spec = rootSpec(view, context, testDialect);
  const { parameters } = spec;
  const sql = (node: QueryExpressionNode) => testDialect.render(node).sql;
  const value = (node: QueryExpressionNode) =>
    sql(node).replace(/\{(\w+):\w+\}/g, (_, name: string) => String(parameters[name]));
  return {
    tables: new Map(
      [...spec.tables.keys()].map((name) => {
        const table = spec.tables.get(name)!;
        return [
          name,
          {
            where: table.where,
            parameters,
            scalars: new Map([...table.scalars].map(([scalar, { body }]) => [scalar, sql(body)])),
          },
        ];
      }),
    ),
    bindings: new Map([...spec.scalars].map(([name, { body }]) => [name, value(body)])),
  };
}

/** The filters of `context` as a level of the test dialect reads them. */
const filtersOf = (context: DBQueryContext) => LevelFilters.of(context.filters, testDialect);

/** The shape of `context` read with the root's placeholder names. */
const rootShape = (context: DBQueryContext) =>
  LevelShape.of(context, filtersOf(context), ROOT_PLACEHOLDERS);

/** A raw statement as the compiler receives it: parsed at the boundary. */
function parsed(query: Query): QueryNode {
  const fragment = toFragmentObject(query);
  return testDialect.parseOrThrow(q.uncached, fragment.sql, fragment.parameters);
}

/** A bucket width for a bucketed context, as the query compiler would derive one. */
const FIVE_MINUTES = { value: 5, unit: 'minutes' } as const;

/** Render a table's WHERE node to SQL, with the values the spec binds for its placeholders. */
function whereSQL(
  table:
    { where?: QueryExpressionNode; parameters?: Readonly<Record<string, unknown>> } | undefined,
): QueryObject | undefined {
  return table?.where
    ? renderCompiledQuery(
        { node: table.where, parameters: table.parameters ?? {}, interning: q.process },
        testDialect,
      )
    : undefined;
}

describe('levelSpec', () => {
  describe('tagged from', () => {
    it("gives a query level of the relation the reading level's window, transform, and selected end", () => {
      const view = buildView({
        tables: {
          t: tableBinding({
            table: 'system.part_log',
            relation: { query: { from: 'system.part_log', where: 'error = 0' } },
          }),
        },
      });
      const window = { start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 2) };
      const reading: DBQueryContext = {
        timerange: window,
        transform: { shift: 'previous_period' },
        selectedEnd: window.end - 1_000,
      };
      const relation = rootSpec(view, reading, testDialect).tables.get('t')!.relation!;
      const root = invocationRoot(relation);
      const carried = root.kind === 'select' ? root.body.context : undefined;
      expect({
        // The spec of every window holds the relation built without a window.
        shared:
          rootSpec(view, {}, testDialect).tables.get('t')!.relation === relation &&
          relation === viewRelation(view.relations.get('t')!.viewRelation),
        carried,
        forwarded:
          carried && relationLevelContext(view.relations.get('t')!.viewRelation, carried, reading),
      }).toEqual({
        shared: true,
        carried: { timezone: 'UTC' },
        forwarded: {
          timezone: 'UTC',
          timerange: window,
          transform: { shift: 'previous_period' },
          selectedEnd: window.end - 1_000,
        },
      });
    });

    it('keeps an unbound_query level without the window, so the relation serves every window', () => {
      const view = buildView({
        tables: {
          t: tableBinding({
            table: 'system.part_log',
            relation: { unbound_query: { from: 'system.part_log', where: 'error = 0' } },
          }),
        },
      });
      const relation = rootSpec(view, {}, testDialect).tables.get('t')!.relation!;
      const root = invocationRoot(relation);
      const carried = root.kind === 'select' ? root.body.context : undefined;
      expect({
        carried,
        forwarded:
          carried &&
          relationLevelContext(view.relations.get('t')!.viewRelation, carried, {
            timerange: { start: 0, end: 1 },
          }),
      }).toEqual({ carried: { timezone: 'UTC' }, forwarded: undefined });
    });
  });

  describe('window parameters', () => {
    it("builds each table's spec once per level spec, over the table node's facts", () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const unbounded = levelSpec(view, rootShape({}), testDialect, OWN_TABLE_SPECS);
      const bounded = levelSpec(
        view,
        rootShape({ timerange: { start: 0, end: 1 } }),
        testDialect,
        OWN_TABLE_SPECS,
      );
      expect({
        same: unbounded.tables.get('t') === unbounded.tables.get('t'),
        predicate: unbounded.tables.get('t')!.where === bounded.tables.get('t')!.where,
        scalars: unbounded.tables.get('t')!.scalars === bounded.tables.get('t')!.scalars,
        missing: unbounded.tables.get('missing'),
      }).toEqual({ same: true, predicate: false, scalars: false, missing: undefined });
    });

    it('gives two contexts that differ only in their window one shape and one spec', () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const first: DBQueryContext = { timerange: { start: 1000, end: 2000 }, filters: [] };
      const second: DBQueryContext = {
        timerange: { start: 5000, end: 9000 },
        selectedEnd: 8000,
        filters: [],
      };
      const spec = levelSpec(view, rootShape(first), testDialect, OWN_TABLE_SPECS);
      expect({
        shape: rootShape(first).equals(rootShape(second)),
        unbounded: rootShape({ filters: [] }).equals(rootShape(first)),
        start: testDialect.render(spec.scalars.get(TIME_START)!.body).sql,
        parameters: [first, second].map(
          (context) => levelParameters(view, context, rootShape(context), filtersOf(context)).bound,
        ),
      }).toEqual({
        shape: true,
        unbounded: false,
        start: '{_time_start:Int64}',
        parameters: [
          {
            _time_start: 1000,
            _time_end: 2000,
            _time_range: 1000,
            _time_grain: 1000,
            _window_start: 1000,
            _window_end: 2000,
          },
          {
            _time_start: 5000,
            _time_end: 8000,
            _time_range: 3000,
            _time_grain: 3000,
            _window_start: 5000,
            _window_end: 9000,
          },
        ],
      });
    });

    it('binds the filters of a nested level without a time range under names of its suffix', () => {
      const view = buildView({ tables: { t: tableBinding() } });
      const root = windowValues({ timerange: { start: 1000, end: 2000 } });
      const level = (service: string): DBQueryContext => ({
        filters: [{ expression: `service = '${service}'` }],
      });
      const windows = new LevelWindows(testDialect);
      const planned = (context: DBQueryContext, bound: Readonly<Record<string, unknown>>) => {
        const filters = filtersOf(context);
        const shape = LevelShape.of(context, filters, windows.window(context, filters, bound));
        return { shape, values: levelParameters(view, context, shape, filters) };
      };
      const checkout = planned(level('checkout'), root);
      const cart = planned(level('cart'), { ...root, ...checkout.values.bound });
      expect({
        windows: [checkout.shape.window, cart.shape.window],
        filters: [checkout.shape, cart.shape].map(
          ({ filters }) => testDialect.render(filters[0]!.predicate).sql,
        ),
        values: [checkout.values, cart.values],
      }).toEqual({
        // The root holds no filter value, and the second level holds another one.
        windows: [{ literals: { suffix: '_1' } }, { literals: { suffix: '_2' } }],
        // Both levels have one skeleton text; each level's context names its placeholder.
        filters: ['service = {_filter_0_0:String}', 'service = {_filter_0_0:String}'],
        values: [
          {
            read: { _filter_0_0: 'checkout' },
            bound: { _filter_0_0_1: 'checkout' },
            context: { parameters: { suffix: '_1', names: ['_filter_0_0'] } },
          },
          {
            read: { _filter_0_0: 'cart' },
            bound: { _filter_0_0_2: 'cart' },
            context: { parameters: { suffix: '_2', names: ['_filter_0_0'] } },
          },
        ],
      });
    });

    it('names the placeholders of a nested level by its shape and its window in the query', () => {
      const root = windowValues({ timerange: { start: 1000, end: 2000 } });
      const view = buildView({ tables: { t: tableBinding() } });
      const windows = new LevelWindows(testDialect);
      const lastSecond: DBQueryContext = {
        timerange: { start: 1000, end: 2000 },
        transform: { window: { value: 500, unit: 'milliseconds' } },
      };
      const shifted: DBQueryContext = {
        timerange: { start: 1000, end: 2000, comparison: { value: -1, unit: 'seconds' } },
        transform: { shift: 'previous_period' },
      };
      const { none } = LevelFilters;
      const scoped = levelParameters(
        view,
        shifted,
        LevelShape.of(shifted, none, windows.window(shifted, none, root)),
        none,
      ).bound;
      expect({
        same: windows.window({ timerange: { start: 1000, end: 2000 }, filters: [] }, none, root),
        shifted: windows.window(shifted, none, root),
        lastSecond: windows.window(lastSecond, none, root),
        shiftedAgain: windows.window(
          {
            ...shifted,
            timerange: { start: 5000, end: 9000, comparison: shifted.timerange!.comparison },
          },
          none,
          root,
        ),
        sameShapeOtherWindow: windows.window(
          {
            ...shifted,
            timerange: { start: 5000, end: 9000, comparison: shifted.timerange!.comparison },
          },
          none,
          { ...root, ...scoped },
        ),
        unbounded: windows.window({}, none, root),
        parameters: scoped,
      }).toEqual({
        same: ROOT_PLACEHOLDERS,
        shifted: { placeholders: { suffix: '_1' } },
        // The transform is no part of a shape, so a level of another window
        // takes the first suffix of the shape whose names hold no other value.
        lastSecond: { placeholders: { suffix: '_1' } },
        shiftedAgain: { placeholders: { suffix: '_1' } },
        sameShapeOtherWindow: { placeholders: { suffix: '_2' } },
        unbounded: { literals: { suffix: '' } },
        parameters: {
          _time_start_1: 0,
          _time_end_1: 1000,
          _time_range_1: 1000,
          _time_grain_1: 1000,
          _window_start_1: 0,
          _window_end_1: 1000,
        },
      });
    });
  });

  describe('route scope', () => {
    const scope = viewScope(testInterning.cached, {
      params: { HostName: { column: 'host_name' } },
      bindings: [],
      where: [q.cached.syntax.expression('has(mapValues(ResourceAttributes), {HostName:String})')],
    });

    // Completion and every query level compile against the spec, so they read
    // the rows the route addresses.
    it('ANDs a comparison per param and every scope.where after the table’s own WHERE', () => {
      const view = parameterizedViewOf(
        {
          spans: { ...tableBinding({ where: "SpanKind = 'SERVER'" }), table: 'spans' },
          catalog: { ...tableBinding(), table: 'catalog', disableAutoScope: true },
        },
        { scope },
      );
      const spec = rootSpec(view, {}, testDialect);
      expect({
        spans: whereSQL(spec.tables.get('spans')),
        catalog: whereSQL(spec.tables.get('catalog')),
      }).toEqual({
        spans: {
          sql: "SpanKind = 'SERVER' AND host_name = {HostName:String} AND has(mapValues(ResourceAttributes), {HostName:String})",
        },
        catalog: undefined,
      });
    });
  });

  describe('filters', () => {
    it('sets where on tables that did not have one', () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, { filters: [{ expression: 'status = 1' }] });
      expect(whereSQL(result.tables.get('t'))).toEqual({ sql: 'status = 1' });
    });

    it('keeps a disjunctive filter grouped when it is ANDed into the table WHERE', () => {
      const view = buildView({ tables: { t: tableBinding({ where: 'c = 3' }) } });
      const result = contextSpec(view, { filters: [{ expression: 'a = 1 OR b = 2' }] });
      expect(whereSQL(result.tables.get('t'))).toEqual({ sql: 'c = 3 AND (a = 1 OR b = 2)' });
    });

    it('AND-merges with an existing where on the table', () => {
      const view = buildView({
        tables: {
          t: tableBinding({
            timestamp: 'Ts',
            where: { sql: 'service = {s:String}', parameters: { s: 'web' } },
          }),
        },
      });
      const result = contextSpec(view, { filters: [{ expression: 'status = 1' }] });

      expect(whereSQL(result.tables.get('t'))).toEqual({
        sql: 'service = {qp0:String} AND status = 1',
        parameters: { qp0: 'web' },
      });
    });

    it('accepts a node expression and binds its value as a filter placeholder', () => {
      // A field filter compares a view scalar with a `q.uncached.param`. The level's
      // shape holds the filter's skeleton, which holds a placeholder in place
      // of the value, and the level binds the value under the placeholder's
      // name.
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const filter = (value: string) => ({
        expression: q.uncached.binary(
          q.uncached.ident('ServiceName'),
          { equal: {} },
          q.uncached.param('ServiceName', value, 'string'),
        ),
      });
      const web: DBQueryContext = { filters: [filter('web')] };
      const api: DBQueryContext = { filters: [filter('api')] };
      expect({
        where: whereSQL(contextSpec(view, web).tables.get('t')),
        shared: rootShape(api).equals(rootShape(web)),
        values: [web, api].map(
          (context) => levelParameters(view, context, rootShape(context), filtersOf(context)).bound,
        ),
      }).toEqual({
        where: { sql: 'ServiceName = {_filter_0_0:String}', parameters: { _filter_0_0: 'web' } },
        shared: true,
        values: [{ _filter_0_0: 'web' }, { _filter_0_0: 'api' }].map((values) => ({
          ...values,
          _time_start: expect.any(Number),
          _time_end: expect.any(Number),
        })),
      });
    });

    it('AND-merges multiple filter entries in order', () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, {
        filters: [{ expression: 'a = 1' }, { expression: 'b = 2' }],
      });
      expect(whereSQL(result.tables.get('t'))).toEqual({ sql: 'a = 1 AND b = 2' });
    });

    it('throws when a filter scopes to a table identifier not defined on the view', () => {
      const view = buildView({ tables: { spans: tableBinding({ timestamp: 'Ts' }) } });
      expect(() =>
        contextSpec(view, {
          filters: [{ expression: 'x = 1', tables: ['logs'] }],
        }),
      ).toThrow(/unknown table identifier/);
    });

    it('restricts filters with a tables scope to only matching tables', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({ timestamp: 'Ts' }),
          metrics: tableBinding({ timestamp: 'Ts' }),
        },
      });
      const result = contextSpec(view, {
        filters: [{ expression: 'tenant = 1' }, { expression: 'span_only = 1', tables: ['spans'] }],
      });

      expect(whereSQL(result.tables.get('spans'))).toEqual({
        sql: 'tenant = 1 AND span_only = 1',
      });
      expect(whereSQL(result.tables.get('metrics'))).toEqual({ sql: 'tenant = 1' });
    });
  });

  describe('timerange', () => {
    it('appends a time-range filter using the table timestamp column', () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, { timerange: { start: 1000, end: 2000 } });

      expect(whereSQL(result.tables.get('t'))).toEqual({
        sql: 'Ts >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Ts < fromUnixTimestamp64Milli({_window_end:Int64})',
        parameters: { _window_start: 1000, _window_end: 2000 },
      });
    });

    it('skips timerange filter for tables without a timestamp column', () => {
      const view = buildView({ tables: { t: tableBinding({}) } });
      const result = contextSpec(view, { timerange: { start: 1000, end: 2000 } });
      expect(result.tables.get('t')!.where).toBeUndefined();
    });

    it('uses each table’s own timestamp column', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({ timestamp: 'Timestamp' }),
          metrics: tableBinding({ timestamp: 'StartTimeUnix' }),
        },
      });
      const result = contextSpec(view, { timerange: { start: 1, end: 2 } });

      expect(whereSQL(result.tables.get('spans'))!.sql).toContain('Timestamp >=');
      expect(whereSQL(result.tables.get('metrics'))!.sql).toContain('StartTimeUnix >=');
    });

    it('combines context filters with the timerange filter into a single where clause', () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, {
        filters: [{ expression: 'status = 1' }],
        timerange: { start: 1000, end: 2000 },
      });

      expect(whereSQL(result.tables.get('t'))).toEqual({
        sql: 'status = 1 AND (Ts >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Ts < fromUnixTimestamp64Milli({_window_end:Int64}))',
        parameters: { _window_start: 1000, _window_end: 2000 },
      });
    });

    it('AND-merges an existing table where with both context filters and timerange', () => {
      const view = buildView({
        tables: {
          t: tableBinding({
            timestamp: 'Ts',
            where: { sql: 'service = {s:String}', parameters: { s: 'web' } },
          }),
        },
      });
      const result = contextSpec(view, {
        filters: [{ expression: 'status = 1' }],
        timerange: { start: 1000, end: 2000 },
      });

      // Order is preserved: pre-existing where, then context filters, then timerange.
      expect(whereSQL(result.tables.get('t'))).toEqual({
        sql: 'service = {qp0:String} AND status = 1 AND (Ts >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Ts < fromUnixTimestamp64Milli({_window_end:Int64}))',
        parameters: { qp0: 'web', _window_start: 1000, _window_end: 2000 },
      });
    });

    it('injects _ts (TIMESTAMP) into each table’s scalars under timerange', () => {
      // The TIMESTAMP scalar exposes the table's raw timestamp column under
      // the context-stable name `_ts`, so downstream queries can reference
      // it without knowing per-table column names.
      const view = buildView({
        tables: {
          spans: tableBinding({ timestamp: 'Timestamp' }),
          metrics: tableBinding({ timestamp: 'StartTimeUnix' }),
        },
      });
      const result = contextSpec(view, { timerange: { start: 1, end: 2 } });

      expect(result.tables.get('spans')!.scalars.get(TIMESTAMP)).toBe(
        "toDateTime64(Timestamp, 3, 'UTC')",
      );
      expect(result.tables.get('metrics')!.scalars.get(TIMESTAMP)).toBe(
        "toDateTime64(StartTimeUnix, 3, 'UTC')",
      );
    });

    it('injects _time_range as a top-level binding equal to the window duration (ms)', () => {
      // The whole-window analogue of `_time_interval`: a scalar query has no
      // buckets, so a window-total `count()` divides by this to read as a rate.
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, {
        timerange: { start: 1000, end: 1000 + 60 * 60 * 1000 }, // 1h window
      });

      expect(result.bindings.get(TIME_RANGE)).toBe(`${60 * 60 * 1000}`);
    });

    it('injects _time_range without a resolution (unlike _time_interval)', () => {
      // `_time_interval` is gated on `resolution` (it needs a bucket grid);
      // `_time_range` is not — the window duration is well-defined for a plain
      // scalar query, which is exactly where the rate denominator is needed.
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, { timerange: { start: 0, end: 2000 } });

      expect(result.bindings.has(TIME_INTERVAL)).toBe(false);
      expect(result.bindings.get(TIME_RANGE)).toBe('2000');
    });

    it('does not inject _time_range when no timerange is set', () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, { filters: [{ expression: 'x = 1' }] });
      expect(result.bindings.has(TIME_RANGE)).toBe(false);
    });

    it('injects _time_grain equal to the full window when there is no resolution', () => {
      // Without buckets the grain a value covers is the whole window, so a scalar
      // rate divides by the same denominator as `_time_range`.
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, { timerange: { start: 0, end: 2000 } });
      expect(result.bindings.get(TIME_GRAIN)).toBe('2000');
    });

    it('does not inject _time_grain when no timerange is set', () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, { filters: [{ expression: 'x = 1' }] });
      expect(result.bindings.has(TIME_GRAIN)).toBe(false);
    });

    it('injects _time_start / _time_end as the window bounds in epoch ms', () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, { timerange: { start: 1000, end: 5000 } });

      expect({
        start: result.bindings.get(TIME_START),
        end: result.bindings.get(TIME_END),
      }).toEqual({
        start: '1000',
        end: '5000',
      });
    });

    it('moves the bounds with a previous_period shift', () => {
      // The bounds describe the *effective* window, like every other time
      // binding: a shifted comparison must bound its subqueries to the window
      // it actually reads, not the one on screen.
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, {
        timerange: { start: 1000, end: 2000, comparison: { value: -1, unit: 'seconds' } },
        transform: { shift: 'previous_period' },
      });

      expect({
        start: result.bindings.get(TIME_START),
        end: result.bindings.get(TIME_END),
      }).toEqual({
        start: '0',
        end: '1000',
      });
    });

    it('ends the window scalars at the selected end of a rounded window', () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const scalars = (result: ReturnType<typeof contextSpec>) =>
        [TIME_START, TIME_END, TIME_RANGE, TIME_GRAIN].map((name) => result.bindings.get(name));
      expect({
        plain: scalars(
          contextSpec(view, { timerange: { start: 1000, end: 5000 }, selectedEnd: 4200 }),
        ),
        shifted: scalars(
          contextSpec(view, {
            timerange: { start: 1000, end: 5000, comparison: { value: -4, unit: 'seconds' } },
            selectedEnd: 4200,
            transform: { shift: 'previous_period' },
          }),
        ),
      }).toEqual({
        plain: ['1000', '4200', '3200', '3200'],
        shifted: ['-3000', '200', '3200', '3200'],
      });
    });

    it('binds both bounds past every row and omits the range when no timerange is set', () => {
      // `_time_start` stays bound so a cumulative counter's born-in-window
      // credit never emits an undeclared identifier — but it must not *fire*.
      // At epoch 0 the guard `StartTimeUnix >= _time_start` is true for every
      // row, so each series is credited its whole pre-retention accumulation on
      // top of the rise; a far-future value contributes nothing instead.
      // `_time_end` is bound the same way for a join target that reads it.
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, { filters: [{ expression: 'x = 1' }] });

      expect(result.bindings.get(TIME_START)).toBe(String(Date.UTC(2200, 0, 1)));
      expect(result.bindings.get(TIME_END)).toBe(String(Date.UTC(2200, 0, 1)));
      expect(result.bindings.has(TIME_RANGE)).toBe(false);
    });
  });

  describe('window bounds resolution (end-to-end compile)', () => {
    it('bounds an attribution subquery over a relation the view never filters', () => {
      // The motivating shape: transcript rows carry no user, so they are scoped
      // by session id through a subquery over the *raw* table. The view's own
      // time predicate never reaches inside that subquery, so without a bound it
      // scans the whole retention window on every query of the view. `WITH`
      // aliases resolve into nested subqueries, which is what lets the emitted
      // parameter reach it — and ClickHouse substitutes a parameter before
      // analysis, so it still prunes the primary key.
      const view = buildView({
        tables: {
          logs: tableBinding({
            timestamp: 'Timestamp',
            where:
              "SessionId IN (SELECT DISTINCT LogAttributes['session.id'] FROM otel_logs " +
              'WHERE Timestamp >= fromUnixTimestamp64Milli(_time_start) - INTERVAL 12 HOUR AND Timestamp < fromUnixTimestamp64Milli(_time_end))',
          }),
        },
      });
      const compiled = compileInContext(parsed('SELECT count() FROM logs'), view, {
        timerange: { start: 1000, end: 5000 },
      });

      expect(compiled.sql).toContain('{_time_start:Int64} AS _time_start');
      expect(compiled.sql).toContain('{_time_end:Int64} AS _time_end');
      expect(compiled.parameters).toMatchObject({ _time_start: 1000, _time_end: 5000 });
      // The reference survives *inside* the subquery, widening intact.
      expect(compiled.sql).toContain(
        'Timestamp >= fromUnixTimestamp64Milli(_time_start) - INTERVAL 12 HOUR',
      );
    });

    it('prunes the bounds when nothing references them', () => {
      // They ride on every timerange-bearing query, so an unreferenced bound
      // must not survive into the emitted WITH.
      const view = buildView({ tables: { logs: tableBinding({ timestamp: 'Timestamp' }) } });
      const compiled = compileInContext(parsed('SELECT count() FROM logs'), view, {
        timerange: { start: 1000, end: 5000 },
      });

      expect(compiled.sql).not.toContain('_time_start');
    });
  });

  describe('transform', () => {
    it('shifts the time-range filter to the previous period', () => {
      // A 1000ms window shifted by a one-second `previous_period` comparison:
      // [1000, 2000) → [0, 1000). Regression test for the bug where
      // `transform` was dropped here, so a `previous_period` comparison
      // queried the current window and every delta came out 0%.
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, {
        timerange: { start: 1000, end: 2000, comparison: { value: -1, unit: 'seconds' } },
        transform: { shift: 'previous_period' },
      });

      expect(whereSQL(result.tables.get('t'))).toEqual({
        sql: 'Ts >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Ts < fromUnixTimestamp64Milli({_window_end:Int64})',
        parameters: { _window_start: 0, _window_end: 1000 },
      });
    });

    it('shifts the time-range filter by an explicit interval', () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, {
        timerange: { start: 1000, end: 2000 },
        transform: { shift: { value: -250, unit: 'milliseconds' } },
      });

      expect(whereSQL(result.tables.get('t'))!.parameters).toEqual({
        _window_start: 750,
        _window_end: 1750,
      });
    });

    it('expands the time-range filter symmetrically', () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, {
        timerange: { start: 1000, end: 2000 },
        transform: { expand: { value: 500, unit: 'milliseconds' } },
      });

      expect(whereSQL(result.tables.get('t'))!.parameters).toEqual({
        _window_start: 500,
        _window_end: 2500,
      });
    });

    it('_time_range keeps the window length across a previous_period shift', () => {
      // A baseline (`previous_period`) compares equal-length windows, so the
      // shifted denominator matches the current one and the delta is honest.
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, {
        timerange: { start: 1000, end: 2000, comparison: { value: -1, unit: 'seconds' } },
        transform: { shift: 'previous_period' },
      });
      // [1000, 2000) → [0, 1000): still a 1000ms window.
      expect(result.bindings.get(TIME_RANGE)).toBe('1000');
    });

    it('_time_range grows when the window is expanded', () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, {
        timerange: { start: 1000, end: 2000 },
        transform: { expand: { value: 500, unit: 'milliseconds' } },
      });
      // [1000, 2000) expanded ±500ms → [500, 2500): a 2000ms window.
      expect(result.bindings.get(TIME_RANGE)).toBe('2000');
    });
  });

  describe('_time_range resolution (end-to-end compile)', () => {
    it('resolves _time_range inside a rate scalar to the window-ms parameter', () => {
      // Mirrors the OTel `Throughput` scalar: a window-total count divided by
      // the selected window's duration. The injected `_time_range` CSE must
      // resolve to the window in milliseconds so the headline rate matches a
      // `_time_interval`-normalised chart.
      const view = buildView({
        tables: {
          spans: tableBinding({
            timestamp: 'Ts',
            scalars: { Rps: 'count() / nullif(_time_range / 1000.0, 0)' },
          }),
        },
      });
      const compiled = compileInContext(parsed('SELECT Rps FROM spans'), view, {
        timerange: { start: 1000, end: 1000 + 60 * 60 * 1000 }, // 1h → 3_600_000 ms
      });

      expect(compiled.sql).toContain('{_time_range:Int64} AS _time_range');
      expect(compiled.parameters).toMatchObject({ _time_range: 3_600_000 });
      expect(compiled.sql).toContain('nullif(_time_range / 1000.0, 0)');
    });
  });

  describe('_time_grain resolution (end-to-end compile)', () => {
    // One identical rate scalar that must read correctly in both contexts — the
    // OTel `Throughput` shape. The `_time_grain` parameter flips between the window
    // and the bucket purely on whether `resolution` is set, with no change to the SQL.
    const rateView = () =>
      buildView({
        tables: {
          spans: tableBinding({
            timestamp: 'Ts',
            scalars: { Rps: 'count() / nullif(_time_grain / 1000.0, 0)' },
          }),
        },
      });

    it('resolves _time_grain to the whole window in a plain (non-bucketed) query', () => {
      const compiled = compileInContext(parsed('SELECT Rps FROM spans'), rateView(), {
        timerange: { start: 1000, end: 1000 + 60 * 60 * 1000 }, // 1h → 3_600_000 ms
      });
      expect(compiled.sql).toContain('{_time_grain:Int64} AS _time_grain');
      expect(compiled.parameters).toMatchObject({ _time_grain: 3_600_000 });
    });

    it('resolves _time_grain to the bucket width in a bucketed (timeseries) query', () => {
      const context: DBQueryContext = {
        timerange: { start: 1000, end: 1000 + 60 * 60 * 1000 },
        resolution: 'low',
        interval: FIVE_MINUTES,
      };
      const intervalMs = contextSpec(rateView(), context).bindings.get(TIME_INTERVAL);
      const compiled = compileInContext(parsed('SELECT Rps FROM spans'), rateView(), context);
      // Same query, now per-bucket: the grain is the bucket width, not the window.
      expect(intervalMs).not.toBe('3600000');
      expect(compiled.sql).toContain('{_time_grain:Int64} AS _time_grain');
      expect(compiled.parameters).toMatchObject({ _time_grain: Number(intervalMs) });
    });
  });

  describe('resolution', () => {
    it('does not inject time bucketing when only resolution is set (no timerange)', () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, { resolution: 'low' });
      const tableScalars = result.tables.get('t')!.scalars;
      expect(tableScalars.has(TIME_BUCKET)).toBe(false);
      expect(tableScalars.has(TIME_INTERVAL)).toBe(false);
    });

    it('throws when a bucketed context names no interval', () => {
      // The width is the query compiler's to derive; deriving a second one here
      // is how the SQL and the client stop agreeing on the same grid.
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      expect(() =>
        contextSpec(view, {
          timerange: { start: 0, end: 60 * 60 * 1000 },
          resolution: 'low',
        }),
      ).toThrow(/must carry the `interval`/);
    });

    it('injects TIME_BUCKET per table and TIME_INTERVAL as a top-level binding under timerange + resolution', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({ timestamp: 'Timestamp' }),
          metrics: tableBinding({ timestamp: 'StartTimeUnix' }),
        },
      });
      const result = contextSpec(view, {
        timerange: { start: 1000, end: 1000 + 60 * 60 * 1000 }, // 1h window
        resolution: 'low',
        interval: FIVE_MINUTES,
      });

      const spansScalars = result.tables.get('spans')!.scalars;
      const metricsScalars = result.tables.get('metrics')!.scalars;

      // TIME_BUCKET expression bakes in each table's own timestamp column.
      expect(spansScalars.get(TIME_BUCKET)!).toContain('Timestamp');
      expect(spansScalars.get(TIME_BUCKET)!).toContain('toStartOfInterval');
      expect(metricsScalars.get(TIME_BUCKET)!).toContain('StartTimeUnix');
      expect(metricsScalars.get(TIME_BUCKET)!).toContain('toStartOfInterval');

      // TIME_INTERVAL is scope-local: only a top-level CSE binding, never a
      // per-table column. Per-row projection would shadow the CSE inside
      // aggregating SELECTs and trip ClickHouse's NOT_AN_AGGREGATE check.
      expect(spansScalars.has(TIME_INTERVAL)).toBe(false);
      expect(metricsScalars.has(TIME_INTERVAL)).toBe(false);

      const intervalBinding = result.bindings.get(TIME_INTERVAL);
      expect(intervalBinding).toBeDefined();
      const intervalExpr = intervalBinding ?? '';
      const intervalMs = Number(intervalExpr);
      expect(Number.isInteger(intervalMs)).toBe(true);
      expect(intervalMs).toBeGreaterThan(0);
    });

    it('injects _time_grain equal to the bucket width when resolution is set', () => {
      // Inside a timeseries each row covers one bucket, so the grain matches
      // `_time_interval` — a rate divides by the bucket, giving a per-bucket value.
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, {
        timerange: { start: 1000, end: 1000 + 60 * 60 * 1000 }, // 1h window
        resolution: 'low',
        interval: FIVE_MINUTES,
      });
      const interval = result.bindings.get(TIME_INTERVAL);
      const grain = result.bindings.get(TIME_GRAIN);
      const intervalExpr = interval ?? 'i';
      const grainExpr = grain ?? 'g';
      expect(grainExpr).toBe(intervalExpr);
      // …and a fraction of the full window, never the whole window.
      expect(grainExpr).not.toBe(`${60 * 60 * 1000}`);
    });

    it("threads the timezone into toStartOfInterval and toDateTime64 (defaults to 'UTC')", () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const result = contextSpec(view, {
        timerange: { start: 0, end: 60 * 60 * 1000 },
        resolution: 'low',
        interval: FIVE_MINUTES,
      });
      const scalars = result.tables.get('t')!.scalars;
      expect(scalars.get(TIME_BUCKET)!).toContain("'UTC'");
      expect(scalars.get(TIMESTAMP)!).toContain("'UTC'");
    });

    it('throws when timezone is not UTC', () => {
      const view = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      expect(() =>
        contextSpec(view, {
          timerange: { start: 0, end: 1000 },
          resolution: 'low',
          interval: FIVE_MINUTES,
          timezone: 'Europe/Amsterdam' as never,
        }),
      ).toThrow(/not supported/);
    });

    it('does not inject TIME_BUCKET / TIME_INTERVAL on tables without a timestamp column', () => {
      const view = buildView({
        tables: {
          withTs: tableBinding({ timestamp: 'Ts' }),
          noTs: tableBinding({}),
        },
      });
      const result = contextSpec(view, {
        timerange: { start: 1, end: 2 },
        resolution: 'low',
        interval: FIVE_MINUTES,
      });

      expect(result.tables.get('withTs')!.scalars.has(TIME_BUCKET)).toBe(true);
      expect(result.tables.get('noTs')!.scalars.has(TIME_BUCKET)).toBe(false);
      expect(result.tables.get('noTs')!.scalars.has(TIME_INTERVAL)).toBe(false);
    });
  });

  describe('view bindings', () => {
    it('declares the view bindings beside the level scalars', () => {
      const view = buildView({
        tables: { t: tableBinding({}) },
        bindings: { Existing: scalarBinding('count()') },
      });
      const result = contextSpec(view, {});
      expect([...result.bindings.keys()]).toEqual([
        'Existing',
        DEPLOYMENT_NAME,
        CLUSTER_NAME,
        TIME_START,
        TIME_END,
      ]);
    });
  });

  describe('classification reuse', () => {
    it("shares a table's classified scalars across windows with the same bucket width", () => {
      const view = buildView({
        tables: { t: tableBinding({ timestamp: 'Ts', scalars: { Model: "Attributes['model']" } }) },
      });
      const scalars = (start: number, bucketed: boolean) =>
        rootSpec(
          view,
          {
            timerange: { start, end: start + 60 * 60 * 1000 },
            ...(bucketed && { resolution: 'low' as const, interval: FIVE_MINUTES }),
          },
          testDialect,
        ).tables.get('t')!.scalars;
      expect({
        otherWindow: scalars(0, false) === scalars(1000, false),
        otherWindowBucketed: scalars(0, true) === scalars(1000, true),
        bucketed: scalars(0, false) === scalars(0, true),
      }).toEqual({ otherWindow: true, otherWindowBucketed: true, bucketed: false });
    });

    it("classifies shared scalars with each table's timestamp", () => {
      const context: DBQueryContext = {
        timerange: { start: 0, end: 60 * 60 * 1000 },
        resolution: 'low',
        interval: FIVE_MINUTES,
      };
      /** Creates two views whose `t` tables share scalars and use different timestamps. */
      const views = () => {
        const a = buildView({
          tables: { t: tableBinding({ timestamp: 'TsA', scalars: { Model: 'm' } }) },
        });
        const other = buildView({ tables: { t: tableBinding({ timestamp: 'TsB' }) } });
        const b = new ParameterizedViewNode(
          new Map([['t', other.relations.get('t')!.withScalars(a.relations.get('t')!.scalars)]]),
          other.ancestors,
          other.bindings,
          other.scope,
          null,
        );
        return { a, b };
      };
      const time = (view: LoweredParameterizedViewNode) => {
        const scalars = contextSpec(view, context).tables.get('t')!.scalars;
        return { ts: scalars.get(TIMESTAMP), bucket: scalars.get(TIME_BUCKET) };
      };
      const aFirst = views();
      const aThenB = [time(aFirst.a), time(aFirst.b)];
      const bFirst = views();
      const bTime = time(bFirst.b);
      const bThenA = [time(bFirst.a), bTime];
      const table = (view: LoweredParameterizedViewNode) =>
        rootSpec(view, context, testDialect).tables.get('t')!;
      const expected = [
        {
          ts: "toDateTime64(TsA, 3, 'UTC')",
          bucket:
            "toDateTime64(toStartOfInterval(TsA, INTERVAL {_time_bucket_count:UInt32} MINUTE, 'UTC'), 3, 'UTC')",
        },
        {
          ts: "toDateTime64(TsB, 3, 'UTC')",
          bucket:
            "toDateTime64(toStartOfInterval(TsB, INTERVAL {_time_bucket_count:UInt32} MINUTE, 'UTC'), 3, 'UTC')",
        },
      ];
      expect({
        aThenB,
        bThenA,
        reused: table(aFirst.b).scalars === table(aFirst.b).scalars,
      }).toEqual({ aThenB: expected, bThenA: expected, reused: true });
    });
  });

  describe('table identity', () => {
    it('shares the parsed WHERE and classification of a binding across route scopes', () => {
      const view = buildView({
        tables: { t: tableBinding({ timestamp: 'Ts', where: 'x = 1', scalars: { Model: 'm' } }) },
      });
      const scope = viewScope(testInterning.cached, {
        params: { Host: { column: 'host' } },
        bindings: [],
        where: [],
      });
      // The same view tables under another scope, as `ViewNode.parameterize` builds them.
      const scoped = new ParameterizedViewNode(
        new Map(
          [...view.relations].map(([name, table]) => [
            name,
            ParameterizedViewRelationNode.over(name, table.viewRelation, scope).withScalars(
              table.scalars,
            ),
          ]),
        ),
        view.ancestors,
        view.bindings,
        scope,
        null,
      );
      const table = (parameterized: typeof view) =>
        rootSpec(parameterized, {}, testDialect).tables.get('t')!;
      expect({
        scalars: table(view).scalars === table(scoped).scalars,
        where: [whereSQL(table(view))?.sql, whereSQL(table(scoped))?.sql],
      }).toEqual({ scalars: true, where: ['x = 1', 'x = 1 AND host = {Host:String}'] });
    });

    it('has a table spec for each view table', () => {
      const view = buildView({
        tables: {
          spans: tableBinding({ timestamp: 'Ts' }),
          logs: tableBinding({}),
        },
      });
      const result = contextSpec(view, {});
      expect([...result.tables.keys()].sort()).toEqual(['logs', 'spans']);
    });

    it('does not mutate the input view', () => {
      const original = buildView({ tables: { t: tableBinding({ timestamp: 'Ts' }) } });
      const before = original.relations.get('t')!.where;
      contextSpec(original, { filters: [{ expression: 'x = 1' }] });
      expect(original.relations.get('t')!.where).toBe(before);
    });
  });
});

it('shares scalar classification across fresh builders, filters, and bucket counts of one unit', () => {
  const view = buildView({
    tables: {
      t: tableBinding({
        timestamp: 'Ts',
        scalars: { Model: "Attributes['model']", Bucket: '_time_bucket' },
      }),
    },
  });
  const first = rootSpec(
    view,
    { timerange: { start: 0, end: 3600000 }, resolution: 'low', interval: FIVE_MINUTES },
    testDialect,
  ).tables.get('t')!;
  const second = rootSpec(
    view,
    {
      timerange: { start: 1000, end: 3601000 },
      resolution: 'low',
      interval: { value: 10, unit: 'minutes' },
      filters: [{ expression: "ServiceName = 'frontend'" }],
    },
    testDialect,
  ).tables.get('t')!;
  expect({
    fixed: first.scalars.get('Model') === second.scalars.get('Model'),
    // The bucket reads its count as a placeholder, so both widths read one scalar.
    bucket: first.scalars.get('Bucket') === second.scalars.get('Bucket'),
    where: first.where === second.where,
  }).toEqual({ fixed: true, bucket: true, where: false });
  expect([...second.scalars.get('Bucket')!.columns!]).toContain('Ts');
});

describe('levelTableSpec', () => {
  it('builds no node again for shapes that differ only in their window', () => {
    const view = buildView({
      tables: { t: tableBinding({ timestamp: 'Ts', where: 'Level > 0' }) },
    });
    const shapes = [0, 1].map((run) =>
      rootShape({ timerange: { start: run * 1_000, end: run * 1_000 + 500 } }),
    );
    expect(
      secondBuildConstructions((run) =>
        levelSpec(view, shapes[run]!, testDialect, OWN_TABLE_SPECS).tables.get('t'),
      ),
    ).toEqual(
      // The window predicate is a placeholder, so both shapes read the predicate the table keeps.
      [],
    );
  });

  it('stores no entry for the filters of a shape and builds their conjunctions for each spec', () => {
    const view = buildView({
      tables: { t: tableBinding({ timestamp: 'Ts', where: 'Level > 0' }) },
    });
    const shape = (run: number) =>
      rootShape({
        timerange: { start: run * 1_000, end: run * 1_000 + 500 },
        filters: [
          { expression: `ServiceName = 'service-${run}'` },
          { expression: `Code = ${run}` },
        ],
      });
    levelSpec(view, shape(0), testDialect, OWN_TABLE_SPECS).tables.get('t');
    const stored = testInterning.size;
    const shapes = [1, 2].map(shape);
    expect({
      constructions: secondBuildConstructions((run) =>
        levelSpec(view, shapes[run]!, testDialect, OWN_TABLE_SPECS).tables.get('t'),
      ),
      stored: testInterning.size - stored,
    }).toEqual({
      // A filter's predicate is uncached, so each spec builds the conjunctions that add the two
      // filters and the window predicate.
      constructions: ['binary bypass constructions=3 distinct=3'],
      stored: 0,
    });
  });

  it("builds no node for an identical view's table predicate", () => {
    const shape = rootShape({ timerange: { start: 0, end: 500 } });
    const views = [0, 1].map(() =>
      buildView({ tables: { t: tableBinding({ timestamp: 'Ts', where: 'Level > 0' }) } }),
    );
    expect(
      secondBuildConstructions((run) =>
        levelSpec(views[run]!, shape, testDialect, OWN_TABLE_SPECS).tables.get('t'),
      ),
    ).toEqual(
      // Both views read the interned leaf of `Level > 0`, so the second spec combines the
      // predicates the first one cached.
      [],
    );
  });
});
