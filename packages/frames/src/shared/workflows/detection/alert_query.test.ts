import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { expandInvocations } from '@noemata/sql/testing/expand_invocations.ts';
import { invocationRoot } from '@noemata/sql/testing/invocation_root.ts';
import { isQueryNode, q, type QueryNode, type QuerySelectNode } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import {
  StructuredNodeQueryNode,
  type NodeQueryStep,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { stepStatement } from '../../testing/node_query_sql.ts';
import { constantSource } from '../../blocks/runtime/expressions/expression_source.ts';
import { secondBuildConstructions } from '../../testing/second_build_constructions.ts';
import { ALERT_FLAG_COLUMNS } from './alert_columns.ts';
import { alertMachineConfig } from './alert_config.ts';
import { ALERT_KEY_COLUMN } from './alert_state.ts';
import { AlertGroupsNode } from './alert_groups_node.ts';
import {
  alertJoinArguments,
  alertJoinStatement,
  alertOrder,
  alertOrderRun,
  alertOutputColumns,
  alertOutputProjection,
  alertOutputProjectionRun,
  alertStateItems,
  alertStateProjection,
  alertStateProjectionRun,
} from './alert_query.ts';

/** The input table of a projection or order run, which the statement reads by name only. */
const INPUT = expr('@expr/raw', constantSource(null));

/** The alert join parts of the group dimensions `names`. */
function alertGroups(names: readonly string[]): AlertGroupsNode {
  return testInterning.cached.object(AlertGroupsNode, { names });
}

const KEY = ALERT_KEY_COLUMN;
const c = (name: string) => q.uncached.ident(['c', name]);
const p = (name: string) => q.uncached.ident(['p', name]);

/** The statement of a single-level query run, or a bound statement, without a render context. */
function statement(query: NodeQueryStep | QueryNode): QuerySelectNode {
  const node = invocationRoot(boundStatement(query));
  if (node.kind !== 'select') {
    throw new TypeError(`expected a select, got ${node.kind}`);
  }
  return node;
}

/** The statement of a single-level query run as `statement` returns it, before its root is read. */
function boundStatement(query: NodeQueryStep | QueryNode): QueryNode {
  if (isQueryNode(query) && !StructuredNodeQueryNode.is(query)) {
    return query;
  }
  return stepStatement(query, [undefined]);
}

/** The select items of a statement, by alias. */
function aliases(select: QuerySelectNode): Array<[string, QueryNode]> {
  return select.body.items.flatMap((item): Array<[string, QueryNode]> =>
    item.kind === 'aliased_select_item'
      ? [[item.body.alias.body, item.body.item.body.expression]]
      : [],
  );
}

function join(options: { limit?: number; orderBy?: { by: Record<string, 'ASC' | 'DESC'> } } = {}) {
  const config = alertMachineConfig({
    definition: {
      levels: { critical: { above: 10 }, warning: { above: 5 } },
      ...(options.limit !== undefined && { limit: options.limit }),
      ...(options.orderBy !== undefined && { order_by: options.orderBy }),
    },
    valueColumn: 'value',
    retire: null,
    flags: 'evaluation',
    conditions: { critical: { comparator: { above: 10 } }, warning: { comparator: { above: 5 } } },
  });
  return statement(
    alertJoinStatement(
      alertJoinArguments(
        testInterning.cached,
        { groups: alertGroups(['service']), carried: [], config },
        ['service', 'value', ...ALERT_FLAG_COLUMNS],
      ),
      undefined,
    ),
  );
}

function selected(query: QuerySelectNode, name: string): QueryNode {
  return aliases(query).find(([alias]) => alias === name)![1];
}

/** The rendered SQL of `node`, which reads template invocations as their bound roots. */
function sql(node: QueryNode): string {
  return testDialect.render(node).sql;
}

describe('AlertJoin', () => {
  test('admits a candidate whose rank fits beside the occupied instances, with a fixed operand first', () => {
    const text = sql(selected(join({ limit: 5 }), 'noemata.internal.alert.admitted'));
    // `<occupied> + <rank> <= <limit>`: the occupied sum precedes the rank slot.
    expect({
      occupiedFirst: / AND sum\([^]*?\) OVER \([^]*?\) \+ row_number\(\) OVER /.test(text),
      limit: text.endsWith(' <= CAST({_alert_limit:Float64} AS Int64)'),
    }).toEqual({ occupiedFirst: true, limit: true });
  });

  test('full-joins the evaluation to the carried state on the key and carries both sides', () => {
    const query = join();
    const text = sql(query);
    expect(text.slice(text.indexOf(' FROM '))).toMatchInlineSnapshot(
      `" FROM __inline_from AS c FULL JOIN __inline_full_join_from AS p ON c.\`noemata.internal.alert.key\` = p.\`noemata.internal.alert.key\`"`,
    );
    expect(selected(query, KEY)).toEqual(q.uncached.call('coalesce', [c(KEY), p(KEY)]));
    expect(selected(query, 'service')).toEqual(
      q.uncached.call('coalesce', [c('service'), p('service')]),
    );
    expect(selected(query, 'value')).toEqual(c('value'));
    expect(selected(query, 'noemata.internal.alert.prior.level')).toEqual(p('level'));
    expect(selected(query, 'noemata.internal.alert.known')).toEqual(
      q.uncached.isNull(p('last_occurrence_ms'), { negated: true }),
    );
  });

  test('the verdict is the hysteresis: a held level keeps until its leave fires, else the highest enter', () => {
    const flag = (name: string) =>
      q.uncached.binary(
        q.uncached.call('coalesce', [c(name), q.uncached.literal({ number: { text: '0' } })]),
        { equal: {} },
        q.uncached.literal({ number: { text: '1' } }),
      );
    const priorRank = q.uncached.case({
      operand: p('level'),
      branches: [
        { when: q.uncached.string('critical'), then: q.uncached.number('3') },
        { when: q.uncached.string('warning'), then: q.uncached.number('2') },
        { when: q.uncached.string('info'), then: q.uncached.number('1') },
      ],
      else: q.uncached.number('0'),
    });
    const level = (name: string, rank: string) => [
      {
        when: q.uncached.binary(
          q.uncached.binary(priorRank, { greater_than_or_equal: {} }, q.uncached.number(rank)),
          { and: {} },
          q.uncached.unary({ not: {} }, flag(`noemata.internal.alert.leave.${name}`)),
        ),
        then: q.uncached.string(name),
      },
      { when: flag(`noemata.internal.alert.enter.${name}`), then: q.uncached.string(name) },
    ];
    expect(sql(selected(join(), 'noemata.internal.alert.evaluated'))).toEqual(
      sql(
        q.uncached.case({
          branches: [
            {
              when: q.uncached.isNull(c('noemata.internal.alert.present'), { negated: true }),
              then: q.uncached.case({
                branches: [
                  ...level('critical', '3'),
                  ...level('warning', '2'),
                  ...level('info', '1'),
                ],
                else: q.uncached.null(),
              }),
            },
          ],
          else: q.uncached.null(),
        }),
      ),
    );
  });

  test('without a limit every candidate is admitted and nothing is rejected', () => {
    const query = join();
    const admitted = selected(query, 'noemata.internal.alert.admitted');
    expect(admitted).toMatchObject({ kind: 'binary' });
    expect(JSON.stringify(admitted)).not.toContain('row_number');
    expect(selected(query, 'noemata.internal.alert.rejected')).toEqual(
      q.uncached.cast(q.uncached.number('0'), 'int64'),
    );
  });

  test('a limit ranks candidates worst-first in a window against the free slots', () => {
    const admitted = JSON.stringify(
      expandInvocations(selected(join({ limit: 2 }), 'noemata.internal.alert.admitted')),
    );
    expect(admitted).toContain('"row_number"');
    // Default ranking: candidate first, level rank, condition distance, then the group value.
    expect(admitted).toContain('"desc"');
    expect(admitted).toContain('"abs"');
    expect(admitted).toContain('"type":"float64"');
    expect(admitted).toContain(
      JSON.stringify(
        q.uncached.cast(
          q.uncached.call('coalesce', [c('value'), q.uncached.number('0')]),
          'float64',
        ),
      ),
    );
    expect(
      JSON.stringify(
        invocationRoot(selected(join({ limit: 2 }), 'noemata.internal.alert.rejected')),
      ),
    ).toContain('"sum"');
  });

  test('an authored order_by ranks by the order stage rank instead', () => {
    const admitted = JSON.stringify(
      invocationRoot(
        selected(
          join({ limit: 1, orderBy: { by: { value: 'ASC' } } }),
          'noemata.internal.alert.admitted',
        ),
      ),
    );
    expect(admitted).toContain('"noemata.internal.alert.order"');
    expect(admitted).not.toContain('"abs"');
  });

  test('counts the rows per instance key so a duplicate fails the transition', () => {
    expect(sql(selected(join(), 'noemata.internal.alert.duplicates'))).toEqual(
      sql(
        q.uncached.over(
          q.uncached.aggregate('count', { star: {} }),
          q.uncached.windowSpecification({
            partition_by: [q.uncached.call('coalesce', [c(KEY), p(KEY)])],
          }),
        ),
      ),
    );
  });
});

/**
 * Whether `a` and `b` bind one template body to equal slot values: nested
 * invocations by their bodies and values, and other nodes by their exact keys.
 */
function sameBind(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => sameBind(value, b[index]));
  }
  if (!QueryInvocationNode.is(a) || !QueryInvocationNode.is(b)) {
    return isQueryNode(a) && isQueryNode(b) && a.exactKey === b.exactKey;
  }
  const left = a;
  const values = b.arguments;
  return (
    left.prepared === b.prepared &&
    left.arguments.length === values.length &&
    left.arguments.every((value, index) => sameBind(value, values[index]))
  );
}

describe('statements over evaluation columns', () => {
  test('bind the join template to the arguments a machine builds once', () => {
    const config = alertMachineConfig({
      definition: { levels: { critical: { above: 10 } } },
      valueColumn: 'value',
      retire: null,
      flags: 'evaluation',
      conditions: { critical: { comparator: { above: 10 } } },
    });
    const options = { groups: alertGroups(['service']), carried: [], config };
    const columns = ['service', 'value', 'noemata.internal.alert.present'];
    const args = alertJoinArguments(testInterning.cached, options, columns);
    const joined = alertJoinStatement(args, undefined);
    expect({
      join: sameBind(alertJoinStatement(args, undefined), joined),
      otherColumns: sameBind(
        alertJoinStatement(
          alertJoinArguments(testInterning.cached, options, [...columns, 'other']),
          undefined,
        ),
        joined,
      ),
    }).toEqual({ join: true, otherColumns: false });
  });
});

describe('an ungrouped detection', () => {
  test('joins its single rows on the constant key of an ungrouped instance', () => {
    const config = alertMachineConfig({
      definition: { levels: { critical: { above: 10 } } },
      valueColumn: 'value',
      retire: null,
      flags: 'evaluation',
      conditions: { critical: { comparator: { above: 10 } } },
    });
    const text = sql(
      statement(
        alertJoinStatement(
          alertJoinArguments(
            testInterning.cached,
            { groups: alertGroups([]), carried: [], config },
            ['value', ...ALERT_FLAG_COLUMNS],
          ),
          undefined,
        ),
      ),
    );
    expect(text.slice(text.indexOf(' FROM '))).toMatchInlineSnapshot(
      `" FROM __inline_from AS c FULL JOIN __inline_full_join_from AS p ON c.\`noemata.internal.alert.key\` = p.\`noemata.internal.alert.key\`"`,
    );
  });
});

describe('the order stage and the projections', () => {
  test('the order stage appends the authored rank beside every column', () => {
    const sort = q.uncached.sort(q.uncached.ident('value'), { direction: { desc: {} } });
    const query = statement(
      alertOrderRun(alertOrder(testInterning.cached, { by: { value: 'DESC' } }), INPUT),
    );
    expect(sql(query)).toEqual(
      sql(
        q.uncached.select({
          items: [
            q.uncached.selectStar(),
            q.uncached.aliasedSelectItem(
              q.uncached.selectItem(
                q.uncached.over(
                  q.uncached.call('row_number'),
                  q.uncached.windowSpecification({ order_by: [sort] }),
                ),
              ),
              q.uncached.unqualifiedIdentifier('noemata.internal.alert.order'),
            ),
          ],
          from: q.uncached.ident('__inline_from'),
          order_by: [sort],
        }),
      ),
    );
  });

  test('the state projection keeps retained rows under the state columns', () => {
    const query = statement(
      alertStateProjectionRun(
        alertStateProjection(
          testInterning.cached,
          alertStateItems(testInterning.cached, ['service']),
          false,
        ),
        INPUT,
      ),
    );
    expect(aliases(query).map(([alias]) => alias)).toEqual([
      KEY,
      'service',
      'level',
      'fired_at',
      'level_since',
      'gate_occurrences',
      'gate_elapsed_ms',
      'history_values',
      'history_levels',
      'last_occurrence_ms',
      'held',
    ]);
    expect(query.body.where).toEqual(
      q.uncached.binary(
        q.uncached.ident('noemata.internal.alert.retained'),
        { equal: {} },
        q.uncached.bool(true),
      ),
    );
  });

  test('the output projection reads the state projection item of an instance column', () => {
    const state = alertStateItems(testInterning.cached, ['service']);
    const output = alertOutputColumns(testInterning.cached, ['service', 'value'], state);
    expect(output[0]).toBe(state[1]);
  });

  test('the output projection includes present rows, level, kind, fired_at, and level_since', () => {
    const query = statement(
      alertOutputProjectionRun(
        alertOutputProjection(
          testInterning.cached,
          alertOutputColumns(
            testInterning.cached,
            [
              'service',
              'value',
              'noemata.internal.alert.present',
              'noemata.internal.alert.enter.critical',
            ],
            alertStateItems(testInterning.cached, ['service']),
          ),
          false,
        ),
        INPUT,
      ),
    );
    expect(aliases(query).map(([alias]) => alias)).toEqual([
      'service',
      'value',
      'level',
      'kind',
      'fired_at',
      'level_since',
      'has_data',
    ]);
    expect(query.body.where).toEqual(
      q.uncached.binary(
        q.uncached.isNull(q.uncached.ident('noemata.internal.alert.present'), { negated: true }),
        { or: {} },
        q.uncached.binary(
          q.uncached.isNull(q.uncached.ident('level'), { negated: true }),
          { or: {} },
          q.uncached.isNull(q.uncached.ident('kind'), { negated: true }),
        ),
      ),
    );
  });
});

test('binds the module-level templates over cached arguments on a second run', () => {
  const config = alertMachineConfig({
    definition: {
      levels: { critical: { above: 10 }, warning: { above: 5 } },
      limit: 3,
      order_by: { by: { value: 'DESC' } },
    },
    valueColumn: 'value',
    retire: null,
    flags: 'evaluation',
    conditions: { critical: { comparator: { above: 10 } }, warning: { comparator: { above: 5 } } },
  });
  const columns = ['second_run_service', 'second_run_value', 'noemata.internal.alert.present'];
  const join = alertJoinArguments(
    testInterning.cached,
    { groups: alertGroups(['second_run_service']), carried: [], config },
    columns,
  );
  const order = alertOrder(testInterning.cached, { by: { value: 'DESC' } });
  const state = alertStateItems(testInterning.cached, ['second_run_service']);
  const output = alertOutputColumns(testInterning.cached, columns, state);
  expect(
    secondBuildConstructions(() => [
      alertJoinStatement(join, undefined),
      boundStatement(alertOrderRun(order, INPUT)),
      boundStatement(
        alertStateProjectionRun(alertStateProjection(testInterning.cached, state, false), INPUT),
      ),
      boundStatement(
        alertOutputProjectionRun(alertOutputProjection(testInterning.cached, output, false), INPUT),
      ),
    ]),
  ).toEqual([
    // The join and order statements, which a run binds; the projections are
    // the interned invocations of the first build. No bound root or node
    // query is built, and the join's column items are cached nodes.
    'invocation uncached constructions=2 distinct=2',
  ]);
});
