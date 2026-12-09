import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { expandInvocations } from '@noemata/sql/testing/expand_invocations.ts';
import type { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import {
  levelContextIn,
  q,
  type QueryNode,
  type QueryRenderContext,
  type QuerySelectNode,
} from '@noemata/sql/query_node.ts';
import type { ResolvedDetectionBurnRate } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { lowerNodeQuery, runLevelContext } from '../../testing/node_query_sql.ts';
import {
  nodeQueryRun,
  type NodeQueryStep,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { effectiveTimerange } from '../../db/window_macro.ts';
import { burnRateDetectionNode } from './detection_node.ts';
import {
  burnRateAlertDefinition,
  burnRateEvaluationWindows,
  burnRateLattice,
} from './burn_rate_lattice.ts';
import { budgetTerms, burnRateQuery, burnRateRun, burnRateStatement } from './burn_rate_query.ts';
import { alertLevelsNode } from './alert_levels_node.ts';

const DETECTION: ResolvedDetectionBurnRate = {
  from: 'traces',
  where: "ServiceName != ''",
  group_by: 'ServiceName',
  sli: 'Availability',
  objective: 99.9,
  window: '30d',
};

const SLI = { good: 'Good', total: 'Total' };
const VALID = 'noemata.internal.burn_rate.valid';

const MINUTE = 60_000;
/** The default lattice's distinct windows at 30 days, ascending, in minutes. */
const WINDOWS = [5, 30, 60, 120, 360, 1440, 4320, 43_200];
const END = Date.parse('2026-09-17T12:00:00Z');
const AMBIENT = {
  timezone: 'UTC' as const,
  roundTimerange: false,
  timerange: { start: END - MINUTE, end: END },
};

function evaluation(
  detection: ResolvedDetectionBurnRate,
  options: { flags?: boolean; lookbackLimitMs?: number } = {},
): NodeQueryStep {
  const lattice = burnRateLattice(detection);
  // Tests below assert the flag-column projection, so the evaluation uses the
  // workbook default alert when the fixture doesn't author its own.
  const levels =
    options.flags === false
      ? null
      : alertLevelsNode(testInterning.cached, detection.alert ?? burnRateAlertDefinition(lattice));
  const statement = burnRateStatement(
    testInterning.cached,
    detection,
    burnRateDetectionNode(testInterning.cached, detection),
    SLI,
    lattice,
    burnRateEvaluationWindows(lattice),
    levels,
  );
  const windows = burnRateEvaluationWindows(lattice);
  const query = burnRateQuery(statement, windows);
  return options.lookbackLimitMs === undefined
    ? query
    : burnRateRun(query, windows, options.lookbackLimitMs);
}

/** The statement with each level's context resolved against {@link AMBIENT}. */
function statement(query: NodeQueryStep): QuerySelectNode {
  return select(lowerNodeQuery(query, AMBIENT, testDialect).node);
}

function select(input: QueryNode | undefined): QuerySelectNode {
  const node = input === undefined ? undefined : expandInvocations(input);
  if (node?.kind !== 'select') {
    throw new TypeError(`expected a select, got ${node?.kind}`);
  }
  return node;
}

/** The relation a select reads, without its alias. */
function relation(node: QueryNode | undefined): QueryNode | undefined {
  return node?.kind === 'aliased_relation' ? node.body.relation : node;
}

/** The levels from the exhaustion level down to the first reading, outermost first. */
function levels(root: QuerySelectNode): QuerySelectNode[] {
  const chain: QuerySelectNode[] = [];
  let current: QueryNode | undefined = root.body.from;
  while (current !== undefined) {
    if (current.kind === 'join') {
      if (!('full' in current.body)) {
        throw new TypeError('expected a full join');
      }
      current = relation(current.body.full.left);
      continue;
    }
    const level = select(current);
    chain.push(level);
    current = level.body.from;
    if (current?.kind === 'syntax') {
      break;
    }
  }
  return chain;
}

/** The join levels' right-hand readings, innermost first, after the first reading. */
function readings(chain: QuerySelectNode[]): QuerySelectNode[] {
  return [
    chain.at(-1)!,
    ...chain
      .slice(3, -1)
      .reverse()
      .map((level) => {
        const from = level.body.from;
        if (from?.kind !== 'join' || !('full' in from.body)) {
          throw new TypeError('expected a full join');
        }
        return select(relation(from.body.full.right));
      }),
  ];
}

/** The select items of a level, by alias. */
function items(level: QuerySelectNode): Array<[string, QueryNode]> {
  return level.body.items.flatMap((item): Array<[string, QueryNode]> =>
    item.kind === 'aliased_select_item'
      ? [[item.body.alias.body, item.body.item.body.expression]]
      : [],
  );
}

const aliases = (level: QuerySelectNode): string[] => items(level).map(([alias]) => alias);
/** `node` with each template invocation in it replaced by its bound root. */
const withoutInvocations = (
  node: QueryNodeBase<string, unknown>,
): QueryNodeBase<string, unknown> =>
  QueryInvocationNode.is(node)
    ? withoutInvocations(node.body)
    : node.mapChildren(withoutInvocations, undefined);
const selected = (level: QuerySelectNode, alias: string): QueryNode =>
  withoutInvocations(items(level).find(([name]) => name === alias)![1]) as QueryNode;
/** The column of the reading of the window of `minutes`, which a reading names by its index. */
const column = (kind: 'good' | 'total' | 'valid', minutes: number): string =>
  `noemata.internal.burn_rate.${kind}_${WINDOWS.indexOf(minutes)}`;

describe('burnRateStatement', () => {
  test('reads every distinct window as a nested level under a trailing transform', () => {
    const lowered = lowerNodeQuery(evaluation(DETECTION), AMBIENT, testDialect);
    const chain = levels(select(lowered.node));
    // The exhaustion level, the synthesized level, the burns level, seven
    // join levels, then the first reading.
    expect(chain).toHaveLength(11);
    const read = readings(chain);
    expect(read.map((level) => runLevelContext(lowered, level.body.context)?.transform)).toEqual(
      WINDOWS.map((minutes) => ({ window: { value: minutes * MINUTE, unit: 'milliseconds' } })),
    );
    const first = read[0]!;
    expect(first.body.from).toBe(testInterning.cached.syntax.relation('traces'));
    expect(first.body.where).toBe(testInterning.cached.valueExpression("ServiceName != ''"));
    expect(first.body.group_by?.elements).toEqual([
      testInterning.cached.valueExpression('ServiceName'),
    ]);
    expect(aliases(first)).toEqual([
      'ServiceName',
      column('good', 5),
      column('total', 5),
      column('valid', 5),
    ]);
    expect(selected(first, column('good', 5))).toEqual(q.uncached.ident('Good'));
    expect(selected(first, column('total', 5))).toEqual(q.uncached.ident('Total'));
  });

  test('joins the readings null-safely on the group dimensions and carries every reading through', () => {
    const query = evaluation(DETECTION);
    // The statement requires NULL extension, so `coalesce` over the
    // dimensions picks the side that has the row even over non-nullable
    // source columns.
    expect(nodeQueryRun(query).query.settings).toEqual({ clickhouse: { join_use_nulls: 1 } });
    const lastJoin = levels(statement(query))[3]!;
    const from = lastJoin.body.from;
    if (from?.kind !== 'join' || !('full' in from.body)) {
      throw new TypeError('expected a full join');
    }
    expect(from.body.full.left).toMatchObject({ body: { alias: { body: 'lhs' } } });
    expect(from.body.full.right).toMatchObject({ body: { alias: { body: 'rhs' } } });
    expect(from.body.full.condition).toEqual({
      on: q.uncached.binary(
        q.uncached.ident(['lhs', 'ServiceName']),
        { is_not_distinct_from: {} },
        q.uncached.ident(['rhs', 'ServiceName']),
      ),
    });
    expect(selected(lastJoin, 'ServiceName')).toEqual(
      q.uncached.call('coalesce', [
        q.uncached.ident(['lhs', 'ServiceName']),
        q.uncached.ident(['rhs', 'ServiceName']),
      ]),
    );
    expect(aliases(lastJoin)).toEqual([
      'ServiceName',
      ...WINDOWS.flatMap((minutes) => [
        column('good', minutes),
        column('total', minutes),
        column('valid', minutes),
      ]),
    ]);
  });

  test('builds the items that carry a reading through the joins once per workflow', () => {
    const chain = levels(statement(evaluation(DETECTION)));
    const item = (level: QuerySelectNode, alias: string) => {
      const entry = level.body.items.find(
        (candidate) =>
          candidate.kind === 'aliased_select_item' && candidate.body.alias.body === alias,
      );
      return entry?.kind === 'aliased_select_item' ? entry : undefined;
    };
    // The two outermost joins both carry the first reading from their left side.
    for (const kind of ['good', 'total', 'valid'] as const) {
      expect(item(chain[3]!, column(kind, 5))).toBe(item(chain[4]!, column(kind, 5)));
    }
    // Every reading selects the same count items under its own alias, which
    // the template body writes and the reading's column slots name.
    const [first, second] = readings(chain);
    for (const kind of ['good', 'total'] as const) {
      expect(item(first!, column(kind, 5))!.body.item).toStrictEqual(
        item(second!, column(kind, 30))!.body.item,
      );
    }
  });

  test('spells a burn from exact budget terms and reads an empty window as burn 0', () => {
    const burns = levels(statement(evaluation(DETECTION)))[2]!;
    expect(aliases(burns)).toEqual([
      'ServiceName',
      'burn_long_1',
      'burn_short_1',
      'burn_long_2',
      'burn_short_2',
      'burn_long_3',
      'burn_short_3',
      'burn_long_4',
      'burn_short_4',
      'noemata.internal.burn_rate.burn_slo',
      VALID,
    ]);
    // burn_short_1 is the 5-minute window; 99.9 scales to 1000 and 1.
    const good = q.uncached.call('coalesce', [
      q.uncached.ident(column('good', 5)),
      q.uncached.number('0'),
    ]);
    const total = q.uncached.call('coalesce', [
      q.uncached.ident(column('total', 5)),
      q.uncached.number('0'),
    ]);
    const bad = q.uncached.case({
      branches: [
        {
          when: q.uncached.binary(
            good,
            { greater_than_or_equal: {} },
            q.uncached.binary(
              q.uncached.cast(total, 'float64'),
              { divide: {} },
              q.uncached.number('2'),
            ),
          ),
          then: q.uncached.cast(q.uncached.binary(total, { subtract: {} }, good), 'float64'),
        },
      ],
      else: q.uncached.binary(
        q.uncached.cast(total, 'float64'),
        { subtract: {} },
        q.uncached.cast(good, 'float64'),
      ),
    });
    expect(selected(burns, 'burn_short_1')).toEqual(
      q.uncached.case({
        branches: [
          {
            when: q.uncached.binary(total, { greater_than: {} }, q.uncached.number('0')),
            then: q.uncached.binary(
              q.uncached.binary(bad, { multiply: {} }, q.uncached.number('1000')),
              { divide: {} },
              q.uncached.call('nullif', [
                q.uncached.binary(
                  q.uncached.cast(total, 'float64'),
                  { multiply: {} },
                  q.uncached.number('1'),
                ),
                q.uncached.number('0'),
              ]),
            ),
          },
        ],
        else: q.uncached.number('0'),
      }),
    );
  });

  test('projects the value as the greatest long burn, the remaining budget, and the flags', () => {
    const root = statement(evaluation(DETECTION));
    const synthesized = levels(root)[1]!;
    expect(aliases(synthesized)).toEqual([
      'ServiceName',
      VALID,
      'burn_long_1',
      'burn_short_1',
      'burn_long_2',
      'burn_short_2',
      'burn_long_3',
      'burn_short_3',
      'burn_long_4',
      'burn_short_4',
      'value',
      'budget_remaining',
    ]);
    expect(selected(synthesized, 'value')).toEqual(
      q.uncached.call(
        'greatest',
        [1, 2, 3, 4].map((pair) => q.uncached.ident(`burn_long_${pair}`)),
      ),
    );
    expect(selected(synthesized, 'budget_remaining')).toEqual(
      q.uncached.binary(
        q.uncached.number('1'),
        { subtract: {} },
        q.uncached.ident('noemata.internal.burn_rate.burn_slo'),
      ),
    );
    expect(aliases(root)).toEqual([
      'ServiceName',
      'burn_long_1',
      'burn_short_1',
      'burn_long_2',
      'burn_short_2',
      'burn_long_3',
      'burn_short_3',
      'burn_long_4',
      'burn_short_4',
      'value',
      'budget_remaining',
      'exhausts_at',
      VALID,
      'noemata.internal.alert.present',
      'noemata.internal.alert.enter.critical',
      'noemata.internal.alert.leave.critical',
      'noemata.internal.alert.enter.warning',
      'noemata.internal.alert.leave.warning',
      'noemata.internal.alert.enter.info',
      'noemata.internal.alert.leave.info',
      'noemata.internal.alert.key',
    ]);
  });

  test('projects the exhaustion instant from the occurrence end, the remaining budget and the burn', () => {
    const exhaustion = levels(statement(evaluation(DETECTION)))[0]!;
    expect(aliases(exhaustion)).toEqual([
      'ServiceName',
      VALID,
      'burn_long_1',
      'burn_short_1',
      'burn_long_2',
      'burn_short_2',
      'burn_long_3',
      'burn_short_3',
      'burn_long_4',
      'burn_short_4',
      'value',
      'budget_remaining',
      'exhausts_at',
    ]);
    const value = q.uncached.ident('value');
    const remaining = q.uncached.ident('budget_remaining');
    const end = q.uncached.ident('_time_end');
    const burning = q.uncached.binary(value, { greater_than: {} }, q.uncached.number('0'));
    // 30 days in milliseconds; the projection is clipped at the end of 2299.
    const projection = q.uncached.binary(
      end,
      { add: {} },
      q.uncached.case({
        branches: [
          {
            when: burning,
            then: q.uncached.binary(
              q.uncached.binary(remaining, { multiply: {} }, q.uncached.number('2592000000')),
              { divide: {} },
              value,
            ),
          },
        ],
        else: q.uncached.number('0'),
      }),
    );
    expect(selected(exhaustion, 'exhausts_at')).toEqual(
      q.uncached.case({
        branches: [
          { when: q.uncached.unary({ not: {} }, burning), then: q.uncached.null() },
          {
            when: q.uncached.binary(remaining, { less_than_or_equal: {} }, q.uncached.number('0')),
            then: q.uncached.fromEpochMillis(end),
          },
          {
            when: q.uncached.binary(
              projection,
              { greater_than: {} },
              q.uncached.number('10413791999999'),
            ),
            then: q.uncached.null(),
          },
        ],
        else: q.uncached.fromEpochMillis(q.uncached.cast(projection, 'int64')),
      }),
    );
  });

  test('an ungrouped detection joins its single rows on true', () => {
    const { group_by: _grouped, ...ungrouped } = DETECTION;
    const chain = levels(statement(evaluation(ungrouped)));
    expect(chain[3]!.body.from).toMatchObject({
      body: { full: { condition: { on: q.uncached.bool(true) } } },
    });
    expect(chain.at(-1)!.body.group_by).toBeUndefined();
  });

  test('recording-only (null levels) drops the level-predicate flag columns', () => {
    const columns = aliases(statement(evaluation(DETECTION, { flags: false })));
    expect(columns).not.toContain('noemata.internal.alert.present');
    expect(columns).not.toContain('noemata.internal.alert.enter.critical');
    expect(columns).toContain('value');
    expect(columns).toContain('budget_remaining');
    expect(columns).toContain('exhausts_at');
  });

  test('binds one interned statement for equal definitions, which every run passes', () => {
    // An authored leave: a default leave is an uncached invocation of the levels node.
    const definition = {
      levels: { critical: { enter: 'burn_long_1 >= 14.4', leave: 'burn_long_1 < 1' } },
    };
    const bound = () => {
      const lattice = burnRateLattice(DETECTION);
      return burnRateStatement(
        testInterning.cached,
        DETECTION,
        burnRateDetectionNode(testInterning.cached, DETECTION),
        SLI,
        lattice,
        burnRateEvaluationWindows(lattice),
        alertLevelsNode(testInterning.cached, definition),
      ).statement;
    };
    expect(bound()).toBe(bound());
  });

  test('a lookback limit binds equal node values and narrows only the reading levels', () => {
    const lattice = burnRateLattice(DETECTION);
    const statement = burnRateStatement(
      testInterning.cached,
      DETECTION,
      burnRateDetectionNode(testInterning.cached, DETECTION),
      SLI,
      lattice,
      burnRateEvaluationWindows(lattice),
      null,
    );
    const windows = burnRateEvaluationWindows(lattice);
    const unlimited = burnRateQuery(statement, windows);
    const limited = burnRateRun(unlimited, windows, 15 * MINUTE);
    expect(limited.query).toBe(unlimited.query);
    expect(limited.arguments).toBe(unlimited.arguments);
    const narrowed = limited.options!.flatMap((options, index) =>
      options === undefined ? [] : [index],
    );
    expect(narrowed.length).toBeGreaterThan(0);
    expect(
      narrowed.every((index) => index >= unlimited.query.queryLevels.length - windows.length),
    ).toBe(true);
  });
});

describe('budgetTerms', () => {
  test('scales the objective out to exact integers', () => {
    expect(budgetTerms(99.9)).toEqual({ scale: 1000, remainder: 1 });
    expect(budgetTerms(99.3)).toEqual({ scale: 1000, remainder: 7 });
    expect(budgetTerms(99)).toEqual({ scale: 100, remainder: 1 });
    expect(budgetTerms(99.95)).toEqual({ scale: 10_000, remainder: 5 });
  });
});

test('caps every burn-rate source window in validation and keeps the production lattice', () => {
  // Invocations are read through their arguments, so the walk reads prepared bodies and slot values.
  const widths = (query: NodeQueryStep): number[] => {
    const lowered = lowerNodeQuery(query, AMBIENT, testDialect);
    const walk = (read: NodeRead): number[] => {
      const context = runLevelContext(
        lowered,
        levelContextIn(read.node, read.environment) as QueryRenderContext | undefined,
      );
      const range = context && effectiveTimerange(context);
      return [
        ...(range ? [(range.end - range.start) / MINUTE] : []),
        ...read.children().flatMap(walk),
      ];
    };
    return walk(NodeRead.of(select(lowered.node)));
  };
  const production = widths(evaluation(DETECTION, { flags: false }));
  const validation = widths(evaluation(DETECTION, { flags: false, lookbackLimitMs: 15 * MINUTE }));
  expect([...new Set(production)].sort((a, b) => a - b)).toEqual([1, ...WINDOWS]);
  expect(validation).toEqual(production.map((width) => Math.min(width, 15)));
});
