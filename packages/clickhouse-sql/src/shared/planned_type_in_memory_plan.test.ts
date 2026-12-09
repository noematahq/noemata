import { describe, expect, it } from 'vitest';
import { q, type QueryNode, type QuerySelectItemNode } from '@noemata/sql/query_node.ts';
import { untypedQueryView } from '@noemata/sql/testing/plan_code_view.ts';
import { scalarValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { InMemoryTableColumns } from '@noemata/sql/plan/in_memory_table_columns.ts';
import { planInMemory } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { typeInMemoryPlan } from '@noemata/sql/plan/type_in_memory_plan.ts';
import type { UntypedStatementPlan } from '@noemata/sql/plan/untyped_plan.ts';
import { clickhouseDialect } from './dialect.ts';

/** A table `ext` with the integer column `a` and the string column `s`. */
const SCHEMAS: ReadonlyMap<string, InMemoryTableColumns> = new Map([
  [
    'ext',
    new InMemoryTableColumns({
      columns: new Set(['a', 's']),
      unorderable: new Set<string>(),
      scalar_types: new Map([
        ['a', { value: { integer: { bits: 32, signed: true } }, nullable: false } as const],
        ['s', scalarValueType('string')],
      ]),
    }),
  ],
]);

const aliased = (item: Parameters<typeof q.uncached.selectItem>[0], alias: string) =>
  q.uncached.aliasedSelectItem(
    q.uncached.selectItem(item),
    q.uncached.unqualifiedIdentifier(alias),
  );

function planned(
  items: QuerySelectItemNode[],
  where?: Parameters<typeof q.uncached.select>[0]['where'],
) {
  return statement(
    q.uncached.select({
      items,
      from: q.uncached.ident('ext'),
      ...(where === undefined ? {} : { where }),
    }),
  );
}

/** The plan of `select`, planned without the inputs. */
function statement(select: QueryNode) {
  const { plan } = planInMemory(select, {}, clickhouseDialect);
  if (!('statement' in plan)) {
    throw new Error(`expected a statement plan, got remote: ${plan.remote.reason}`);
  }
  return plan.statement;
}

/** The keyword of the typing of `plan` over {@link SCHEMAS}, or `in_memory`. */
function keywordOf(plan: UntypedStatementPlan): string {
  const typed = typeInMemoryPlan(plan, SCHEMAS, clickhouseDialect.inMemoryTypeRules, []);
  return 'remote' in typed ? typed.remote.keyword : 'in_memory';
}

describe('untyped statement plans', () => {
  it('plans recognized operations over unresolved names, without types', () => {
    const statement = planned(
      [aliased(q.uncached.coalesce([q.uncached.ident('a'), q.uncached.number(0)]), 'y')],
      q.uncached.binary(q.uncached.ident('a'), { greater_than: {} }, q.uncached.number(2)),
    );
    const two = {
      expression: { literal: { value: 2, id: expect.any(Number) } },
      type: expect.anything(),
    };
    const zero = {
      expression: { literal: { value: 0, id: expect.any(Number) } },
      type: expect.anything(),
    };
    const a = { name: { identifier: 'a', reads: { column: null } } };
    const operands = [{ argument: { index: 0 } }, { argument: { index: 1 } }];
    expect({
      query: untypedQueryView(statement.code, statement.query),
      fragments: statement.fragments.map(({ body }) => body),
    }).toEqual({
      query: {
        rows: {
          source: { external_table: { name: 'ext', alias: null } },
          with: { declared: [], enclosing: [] },
          array_join: null,
          where: { fragment: { index: 1, arguments: [a, { constant: two }] } },
          items: [
            {
              computed: {
                output: 'y',
                expression: { fragment: { index: 0, arguments: [a, { constant: zero }] } },
                windows: [],
                kind: 'coalesce',
                call: null,
              },
            },
          ],
          sorts: [],
          slice: null,
        },
      },
      // The planner plans the select items before WHERE.
      fragments: [
        { apply: { op: { coalesce: {} }, arguments: operands } },
        { apply: { op: { compare: { operator: 'greater_than' } }, arguments: operands } },
      ],
    });
  });
});

describe('typing refusals', () => {
  const keyword = (
    items: QuerySelectItemNode[],
    where?: Parameters<typeof q.uncached.select>[0]['where'],
  ) => keywordOf(planned(items, where));

  it('refuses with the clause keyword an expression that plans but does not type', () => {
    const a = q.uncached.ident('a');
    const s = q.uncached.ident('s');
    expect({
      typed: keyword([aliased(q.uncached.coalesce([a, q.uncached.number(0)]), 'y')]),
      projection: keyword([aliased(q.uncached.binary(a, { greater_than: {} }, s), 'y')]),
      where: keyword([q.uncached.selectItem(a)], q.uncached.binary(a, { greater_than: {} }, s)),
    }).toEqual({ typed: 'in_memory', projection: 'projection_item', where: 'where_expression' });
  });

  it('checks tables, names and star outputs against the inputs', () => {
    const a = q.uncached.ident('a');
    expect({
      table: keywordOf(
        statement(
          q.uncached.select({ items: [q.uncached.selectItem(a)], from: q.uncached.ident('t') }),
        ),
      ),
      column: keyword([q.uncached.selectItem(q.uncached.ident('b'))]),
      duplicate: keyword([q.uncached.selectStar(), q.uncached.selectItem(a)]),
    }).toEqual({
      table: 'not_external_table',
      column: 'unknown_column',
      duplicate: 'duplicate_output_name',
    });
  });
});

describe('grouped typing', () => {
  it('reads a node over the grouped rows as the grouping key its row value equals', () => {
    const a = q.uncached.ident('a');
    const key = () => q.uncached.coalesce([a, q.uncached.number(0)]);
    const plan = statement(
      q.uncached.select({
        items: [aliased(q.uncached.coalesce([key(), q.uncached.number(1)]), 'k')],
        from: q.uncached.ident('ext'),
        group_by: [key()],
      }),
    );
    const typed = typeInMemoryPlan(plan, SCHEMAS, clickhouseDialect.inMemoryTypeRules, []);
    if (!('plan' in typed)) {
      throw new Error(`expected a typed plan, got remote: ${typed.remote.reason}`);
    }
    const [aggregate, compute] = typed.plan.operations;
    expect({
      keys: aggregate && 'aggregate' in aggregate ? aggregate.aggregate.keys.length : null,
      reads:
        compute && 'compute' in compute
          ? JSON.stringify(compute.compute.columns[0]!.expression).includes('__group_0')
          : null,
    }).toEqual({ keys: 1, reads: true });
  });
});
