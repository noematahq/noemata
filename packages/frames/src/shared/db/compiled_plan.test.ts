import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import { referencedTables } from '@noemata/sql/table_references.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { bindMockStatement } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { compiledPlan } from './compiled_plan.ts';
import { EnginePlan, textParameters, type PlanDriver } from './engine_plan.ts';
import type { QueryPlan } from './query_plan.ts';
import { ExecutionRegions } from './execution_regions.ts';
import { planId } from './plan_id.ts';
import { compiledStatementOf as compiled } from './testing/compiled_statement.ts';

const u = q.uncached;

/** The SQL text of `plan` with its values bound by `driver` (`DBDriver.bind`). */
function readable(driver: PlanDriver, plan: QueryPlan): string {
  const text = EnginePlan.of(plan).text();
  return driver.bind({
    sql: text.sql,
    parameters: textParameters(text, plan.values),
    placeholders: text.placeholders,
  }).readable;
}

/** A driver over the test dialect that counts the statements it composes and prints. */
function countingDriver(): { driver: PlanDriver; printed: () => number; composed: () => number } {
  let printed = 0;
  let composed = 0;
  const dialect: QueryDialect = Object.create(testDialect, {
    print: {
      value: (...args: Parameters<QueryDialect['print']>) => {
        printed++;
        return testDialect.print(...args);
      },
    },
    ast: {
      value: (...args: Parameters<QueryDialect['ast']>) => {
        composed++;
        return testDialect.ast(...args);
      },
    },
  });
  return {
    driver: {
      queryDialect: dialect,
      render: (node, options) => testDialect.render(node, options),
      bind: bindMockStatement,
    },
    printed: () => printed,
    composed: () => composed,
  };
}

/** The number of compositions of the statement of `plan` that one execution of it makes. */
function executionCompositions(
  plan: EnginePlan,
  regions: ExecutionRegions,
  composed: () => number,
): number {
  const before = composed();
  using _execution = plan.open(regions);
  return composed() - before;
}

/** `SELECT name FROM plans WHERE id > <threshold> AND zone = {Zone:String}` */
const filtered = (threshold: number): QueryNode =>
  u.select({
    items: [u.selectItem(u.ident('name'))],
    from: u.ident('plans'),
    where: u.binary(
      u.binary(u.ident('id'), { greater_than: {} }, u.param(undefined, threshold, 'int64')),
      { and: {} },
      u.syntax.expression('zone = {Zone:String}'),
    ),
  });

describe('compiledPlan', () => {
  it('identifies a statement by its structure, and a plan by its structure and the values it binds', () => {
    const { driver } = countingDriver();
    const regions = new ExecutionRegions();
    const plan = (node: QueryNode, parameters: Record<string, unknown> = {}) =>
      compiledPlan(driver, compiled(node, parameters), { regions, target: { closed: true } });
    const one = plan(filtered(1), { Zone: 'a' });
    const oneAgain = plan(filtered(1), { Zone: 'a' });
    const two = plan(filtered(2), { Zone: 'a' });
    const zone = plan(filtered(1), { Zone: 'b' });
    const other = plan(u.select({ items: [u.selectItem(u.ident('id'))], from: u.ident('plans') }));
    expect({
      // The values are compared by value: two compositions of equal trees have one key.
      sameKey: one.key === oneAgain.key,
      // A value of the tree and a value of the compile each change the key and not the statement.
      treeValue: { statement: one.statementKey === two.statementKey, key: one.key === two.key },
      compiledValue: {
        statement: one.statementKey === zone.statementKey,
        key: one.key === zone.key,
      },
      structure: one.statementKey === other.statementKey,
      id: [one, two, zone, other].map(({ id, statementKey }) => id === planId(statementKey)),
      // A plan that binds no value has the statement key as its key.
      bare: other.key === other.statementKey,
      keyed: one.key.startsWith(`${one.statementKey}.`),
    }).toEqual({
      sameKey: true,
      treeValue: { statement: true, key: false },
      compiledValue: { statement: true, key: false },
      structure: false,
      id: [true, true, true, true],
      bare: true,
      keyed: true,
    });
  });

  it('prints the statement on the first read of its text, and not for its identity', () => {
    const { driver, printed } = countingDriver();
    const regions = new ExecutionRegions();
    const plan = compiledPlan(driver, compiled(filtered(1), { Zone: 'a', Unused: 1 }), {
      regions,
      target: { closed: true },
    });
    const planned = printed();
    const text = EnginePlan.of(plan).text();
    const read = { holes: plan.holes, values: plan.values, again: EnginePlan.of(plan).text() };
    expect({
      planned,
      printed: printed(),
      sql: text.sql,
      positions: text.positions,
      holes: read.holes,
      values: read.values,
      held: read.again === text,
    }).toEqual({
      planned: 0,
      printed: 1,
      sql: 'SELECT name FROM plans WHERE id > {qp0:Int64} AND zone = {qp1:String}',
      positions: { qp0: 0, qp1: 1 },
      // A value of the compile that the statement does not read takes no hole.
      holes: [{ constant: { type: 'Int64' } }, { lookup: { name: 'Zone', type: 'String' } }],
      values: [1, 'a'],
      held: true,
    });
  });

  it('holds the tables that the statement reads, without the names of its CTEs', () => {
    const { driver } = countingDriver();
    const recent = u.cte(
      u.unqualifiedIdentifier('recent'),
      u.select({ items: [u.selectStar()], from: u.ident('plans') }),
    );
    const node = u.select({
      with: { entries: [recent] },
      items: [u.selectStar()],
      from: u.ident('recent'),
      where: u.in(u.ident('zone'), {
        subquery: u.select({ items: [u.selectItem(u.ident('zone'))], from: u.ident('zones') }),
      }),
    });
    const statement = EnginePlan.of(
      compiledPlan(driver, compiled(node), {
        regions: new ExecutionRegions(),
        target: { closed: true },
      }),
    );
    const { tables } = statement;
    expect({ tables: [...tables].sort(), held: statement.tables === tables }).toEqual({
      tables: ['plans', 'zones'],
      held: true,
    });
  });

  it('holds the tables that the walk of the compiled tree finds, for kept and unkept builds', () => {
    const { driver } = countingDriver();
    const builds = (b: typeof q.cached) => {
      const recent = b.cte(
        b.unqualifiedIdentifier('recent'),
        b.select({ items: [b.selectStar()], from: b.ident('plans') }),
      );
      // A closed subquery that reads the CTE name, which the select around its reference binds.
      const fromRecent = b.select({
        items: [b.selectItem(b.ident('zone'))],
        from: b.ident('recent'),
      });
      return [
        b.select({
          with: { entries: [recent] },
          items: [b.selectStar()],
          from: b.join({ cross: { left: b.ident('recent'), right: b.ident('regions') } }),
          where: b.in(b.ident('zone'), { subquery: fromRecent }),
        }),
        b.select({ items: [b.selectStar()], from: fromRecent }),
        b.select({ items: [b.selectStar()], from: b.syntax.relation('events AS e') }),
        b.syntax.statement('SELECT * FROM logs WHERE id IN (SELECT id FROM spans)'),
        b.select({
          items: [b.selectStar()],
          from: b.ident('plans'),
          where: b.syntax.expression('zone IN (SELECT zone FROM zones)'),
        }),
      ];
    };
    const tables = (node: QueryNode) =>
      [
        ...EnginePlan.of(
          compiledPlan(driver, compiled(node), {
            regions: new ExecutionRegions(),
            target: { closed: true },
          }),
        ).tables,
      ].sort();
    const nodes = [...builds(q.uncached), ...builds(q.cached)];
    expect(nodes.map((node) => [tables(node), tables(node)])).toEqual(
      nodes.map((node) => {
        const walked = [...referencedTables(node, testDialect.context)].sort();
        return [walked, walked];
      }),
    );
  });

  it('holds the statement open for the lifetime it was given, and prints the same text after it', () => {
    const { driver, composed } = countingDriver();
    const regions = new ExecutionRegions();
    const lifetime = new DisposableStack();
    const open = EnginePlan.of(
      compiledPlan(driver, compiled(filtered(1), { Zone: 'a' }), { regions, target: { lifetime } }),
    );
    const closed = EnginePlan.of(
      compiledPlan(driver, compiled(filtered(1), { Zone: 'a' }), {
        regions,
        target: { closed: true },
      }),
    );
    const during = {
      open: executionCompositions(open, regions, composed),
      closed: executionCompositions(closed, regions, composed),
    };
    const openText = open.text();
    lifetime.dispose();
    expect({
      during,
      after: executionCompositions(open, regions, composed),
      // The text printed from the open statement equals the text of a composition after the close.
      text: closed.text(),
    }).toEqual({ during: { open: 0, closed: 1 }, after: 1, text: openText });
  });

  it('prints the text of a plan after the store of its nodes was disposed', () => {
    const { driver } = countingDriver();
    const regions = new ExecutionRegions();
    const store = q.table();
    const b = store.cached;
    const node = b.select({
      items: [b.selectItem(b.ident('name'))],
      from: b.ident('plans'),
      where: b.binary(
        b.binary(b.ident('id'), { add: {} }, b.number(1)),
        { greater_than: {} },
        b.binary(b.ident('id'), { multiply: {} }, b.number(2)),
      ),
    });
    const plan = (): EnginePlan =>
      EnginePlan.of(
        compiledPlan(driver, compiled(node, {}, store), { regions, target: { closed: true } }),
      );
    const before = plan();
    const after = plan();
    const sql = before.text().sql;
    store[Symbol.dispose]();
    expect({ sql, after: after.text().sql }).toEqual({
      sql: 'SELECT name FROM plans WHERE id + 1 > id * 2',
      after: sql,
    });
  });

  it('gives values of one literal slot type of an expression template one statement key and different plan keys', () => {
    const driver: PlanDriver = {
      queryDialect: clickhouseDialect,
      render: (node, options) => clickhouseDialect.render(node, options),
      bind: bindMockStatement,
    };
    const regions = new ExecutionRegions();
    const slots = { number: 'number', string: 'string', bool: 'bool' } as const;
    const values = {
      number: [u.number(5), u.number('5.5'), u.number('1e3')],
      string: [u.string('a'), u.string('b')],
      bool: [u.bool(true), u.bool(false)],
    };
    const outcome = Object.fromEntries(
      (Object.keys(slots) as (keyof typeof slots)[]).map((kind) => {
        const template = q.template({ value: slots[kind] }, ({ value }, tq) =>
          tq.call('f', [value]),
        );
        const plans = values[kind].map((value) =>
          compiledPlan(
            driver,
            compiled(
              u.select({
                items: [u.selectItem(template.bind({ value }))],
                from: u.ident('plans'),
              }),
            ),
            { regions, target: { closed: true } },
          ),
        );
        return [
          kind,
          {
            statement: plans.every((plan) => plan.statementKey === plans[0]!.statementKey),
            id: plans.every((plan) => plan.id === plans[0]!.id),
            keys: new Set(plans.map((plan) => plan.key)).size,
            sql: [...new Set(plans.map((plan) => EnginePlan.of(plan).text().sql))],
            readable: plans.map((plan) => readable(driver, plan)),
          },
        ];
      }),
    );
    expect(outcome).toEqual({
      number: {
        statement: true,
        id: true,
        keys: 3,
        // One text, with the placeholder of the literal's position.
        sql: ['SELECT f({qp0:Float64}) FROM plans'],
        readable: [
          'SELECT f(5) FROM plans',
          'SELECT f(5.5) FROM plans',
          'SELECT f(1e3) FROM plans',
        ],
      },
      string: {
        statement: true,
        id: true,
        keys: 2,
        sql: ['SELECT f({qp0:String}) FROM plans'],
        readable: ["SELECT f('a') FROM plans", "SELECT f('b') FROM plans"],
      },
      bool: {
        statement: true,
        id: true,
        keys: 2,
        sql: ['SELECT f({qp0:Bool}) FROM plans'],
        readable: ['SELECT f(true) FROM plans', 'SELECT f(false) FROM plans'],
      },
    });
  });

  it('digests a Map parameter value by its entries', () => {
    const { driver } = countingDriver();
    const regions = new ExecutionRegions();
    const plan = (value: Map<string, number>) =>
      compiledPlan(driver, compiled(filtered(1), { Zone: value }), {
        regions,
        target: { closed: true },
      });
    const one = plan(new Map([['a', 1]]));
    const two = plan(new Map([['a', 2]]));
    const again = plan(new Map([['a', 1]]));
    expect({
      statement: one.statementKey === two.statementKey,
      key: one.key === two.key,
      equal: one.key === again.key,
    }).toEqual({ statement: true, key: false, equal: true });
  });

  it('plans with a disposed lifetime as without one, and leaves no statement open', () => {
    const { driver, composed } = countingDriver();
    const regions = new ExecutionRegions();
    using store = q.table();
    const b = store.cached;
    const node = b.select({ items: [b.selectItem(b.ident('name'))], from: b.ident('plans') });
    const lifetime = new DisposableStack();
    lifetime.dispose();
    const before = store.openStatements;
    const statement = EnginePlan.of(
      compiledPlan(driver, compiled(node, {}, store), { regions, target: { lifetime } }),
    );
    expect({
      openStatements: store.openStatements,
      compositions: executionCompositions(statement, regions, composed),
    }).toEqual({ openStatements: before, compositions: 1 });
  });

  it('composes again for the text of an open plan whose store table was disposed', () => {
    const { driver, composed } = countingDriver();
    const regions = new ExecutionRegions();
    const store = q.table();
    const b = store.cached;
    const node = b.select({
      items: [b.selectItem(b.ident('name'))],
      from: b.ident('plans'),
      where: b.binary(b.ident('id'), { greater_than: {} }, b.number(1)),
    });
    const lifetime = new DisposableStack();
    const statement = EnginePlan.of(
      compiledPlan(driver, compiled(node, {}, store), { regions, target: { lifetime } }),
    );
    const during = executionCompositions(statement, regions, composed);
    store[Symbol.dispose]();
    const before = composed();
    const sql = statement.text().sql;
    expect({ during, after: composed() - before, sql }).toEqual({
      during: 0,
      after: 1,
      sql: 'SELECT name FROM plans WHERE id > 1',
    });
    lifetime.dispose();
  });

  it('binds the literal slot values of a statement template beside its prepared body', () => {
    const { driver } = countingDriver();
    const regions = new ExecutionRegions();
    const template = q.template('statement', { bound: 'number', name: 'string' }, (slots, tq) =>
      tq.select({
        items: [tq.selectItem(tq.ident('name'))],
        from: tq.ident('plans'),
        where: tq.binary(
          tq.binary(tq.ident('id'), { greater_than: {} }, slots.bound),
          { and: {} },
          tq.binary(tq.ident('zone'), { equal: {} }, slots.name),
        ),
      }),
    );
    const plan = (bound: number, name: string) =>
      compiledPlan(
        driver,
        compiled(template.bind({ bound: u.number(bound), name: u.string(name) })),
        {
          regions,
          target: { closed: true },
        },
      );
    const three = plan(3, 'a');
    const four = plan(4, 'a');
    expect({
      // The literal values are values of the plan, so they do not change the statement or its ID.
      statement: three.statementKey === four.statementKey,
      id: three.id === four.id,
      key: three.key === four.key,
      sql: [EnginePlan.of(three).text().sql, EnginePlan.of(four).text().sql],
      readable: [readable(driver, three), readable(driver, four)],
      values: [three.values, four.values],
    }).toEqual({
      statement: true,
      id: true,
      key: false,
      // A literal slot value prints as the placeholder of its position, and a reader binds its value.
      sql: [
        'SELECT name FROM plans WHERE id > {qp0:Float64} AND zone = {qp1:String}',
        'SELECT name FROM plans WHERE id > {qp0:Float64} AND zone = {qp1:String}',
      ],
      readable: [
        "SELECT name FROM plans WHERE id > 3 AND zone = 'a'",
        "SELECT name FROM plans WHERE id > 4 AND zone = 'a'",
      ],
      values: [
        ['3', 'a'],
        ['4', 'a'],
      ],
    });
  });
});
