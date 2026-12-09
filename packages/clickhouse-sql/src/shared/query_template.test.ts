import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { invocationRoot } from '@noemata/sql/testing/invocation_root.ts';
import { q, type QueryExpressionNode, type QueryNode } from '@noemata/sql/query_node.ts';
import { compileQuery } from '@noemata/sql/compile/compile_query.ts';
import { expressionFacts } from '@noemata/sql/compile/expression_facts.ts';
import type { ViewSpec } from '@noemata/sql/compile/view_spec.ts';
import { viewBinding } from '@noemata/sql/compile/view_spec.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { scalarValueType } from '@noemata/sql/plan/in_memory_type.ts';
import { clickhouseDialect as dialect } from './dialect.ts';

const spec: ViewSpec = {
  tables: { size: 0, keys: () => [], get: () => undefined, declaring: () => [] },
  scalars: new Map([
    ['Logical', viewBinding(q.cached, 'Logical', q.uncached.ident('physical'), dialect)],
  ]),
  aggregating: new Set(),
  hidden: new Set(),
  parameters: {},
  build: testInterning.cached,
};
const select = (expression: QueryExpressionNode) =>
  q.uncached.select({ items: [q.uncached.selectItem(expression)] });

describe('portable templates in ClickHouse', () => {
  it('keeps bound child templates inside native nodes intact', () => {
    const child = q.template({ value: 'literal' }, ({ value }, tq) => tq.call('abs', [value]));
    const wrapped = q.uncached.native(child.bind({ value: q.uncached.number(-7) }), 'clickhouse');
    const parent = q.template({ other: 'literal' }, ({ other }, tq) =>
      tq.call('plus', [wrapped, other]),
    );
    const bound = parent.bind({ other: q.uncached.number(2) });
    const ordinary = q.uncached.call('plus', [wrapped, q.uncached.number(2)]);
    expect(invocationRoot(bound)).toEqual(ordinary);
    expect(dialect.render(bound)).toEqual(dialect.render(ordinary));
    expect(dialect.render(bound).sql).toBe('plus(abs(-7), 2)');
  });

  it('shares repeated compound arguments through parsing and resolves them in view compilation', () => {
    const template = q.template({ source: 'expression' }, ({ source }, tq) =>
      tq.call('plus', [source, source]),
    );
    const bound = template.bind({ source: q.uncached.call('abs', [q.uncached.ident('Logical')]) });
    expect(bound.parse(dialect.context)).toBe(bound);
    const compiled = compileQuery(select(bound), spec, dialect);
    expect(dialect.render(compiled)).toEqual(
      dialect.render(
        compileQuery(
          select(
            q.uncached.call('plus', [
              q.uncached.call('abs', [q.uncached.ident('Logical')]),
              q.uncached.call('abs', [q.uncached.ident('Logical')]),
            ]),
          ),
          spec,
          dialect,
        ),
      ),
    );
  });

  it('compiles JSON scalar parameters containing expression-shaped data', () => {
    const payload = [
      { template: 'welcome' },
      { native: { node: 'data' } },
      { template_slot: { index: 0 } },
    ];
    const scalar = q.uncached.param('p', payload, 'json');
    const template = q.template({ source: 'identifier' }, ({ source }, tq) =>
      tq.call('toString', [source]),
    );
    const current = {
      ...spec,
      scalars: new Map([['Payload', viewBinding(q.cached, 'Payload', scalar, dialect)]]),
    };
    const compiled = compileQuery(
      select(template.bind({ source: q.uncached.ident('Payload') })),
      current,
      dialect,
    );
    const rendered = dialect.render(compiled);
    expect(rendered.parameters).toEqual({ qp0: payload });
    expect(rendered).toEqual(
      dialect.render(
        compileQuery(
          select(q.uncached.call('toString', [q.uncached.ident('Payload')])),
          current,
          dialect,
        ),
      ),
    );
  });

  it('resolves scalar dependencies in a bound template', () => {
    const template = q.template({ source: 'expression' }, ({ source }, tq) =>
      tq.call('abs', [source]),
    );
    const bound = template.bind({ source: q.uncached.ident('Logical') });
    const compiled = compileQuery(select(bound), spec, dialect);
    const expanded = compileQuery(
      select(q.uncached.call('abs', [q.uncached.ident('Logical')])),
      spec,
      dialect,
    );
    expect(dialect.render(compiled)).toEqual(dialect.render(expanded));
    expect(dialect.render(compiled).sql).toContain('physical');
  });

  it('resolves fixed text definitions against each view independently', () => {
    const template = q.template({}, () => q.uncached.syntax.expression('{bound:Int64}'));
    for (const bound of [1, 2]) {
      const current = { ...spec, parameters: { bound } };
      const query = compileQuery(select(template.bind({})), current, dialect);
      const baseline = compileQuery(
        select(q.uncached.syntax.expression('{bound:Int64}')),
        current,
        dialect,
      );
      expect(dialect.render(query)).toEqual(dialect.render(baseline));
    }
  });

  it('composes the value of a slot that the body reads twice once', () => {
    const template = q.template({ source: 'expression' }, ({ source }, tq) =>
      tq.call('plus', [source, source]),
    );
    const rendered = [
      q.uncached.param(undefined, 7, 'int64'),
      dialect.parseExpressionOrThrow(q.uncached, '{n:Int64} + 1'),
    ].map((source) => {
      const { sql, parameters } = dialect.render(
        q.uncached.select({
          items: [
            q.uncached.selectItem(q.uncached.param('n', 2, 'int64')),
            q.uncached.selectItem(template.bind({ source })),
          ],
        }),
      );
      return { sql, parameters };
    });
    expect(rendered).toEqual([
      {
        sql: 'SELECT {qp0:Int64}, plus({qp1:Int64}, {qp1:Int64})',
        parameters: { qp0: 2, qp1: 7 },
      },
      {
        sql: 'SELECT {qp0:Int64}, plus({n:Int64} + 1, {n:Int64} + 1)',
        parameters: { qp0: 2 },
      },
    ]);
  });

  it('preserves fixed macros and subquery level metadata', () => {
    const template = q.template({ source: 'expression' }, ({ source }, tq) =>
      tq.call('plus', [source, tq.timeInterval(tq.number(60_000))]),
    );
    const bound = template.bind({ source: q.uncached.number(1) });
    const query = (expression: QueryExpressionNode): QueryNode =>
      q.uncached.select({
        context: {
          timerange: { start: 0, end: 3600000 },
          resolution: { interval: { value: 1, unit: 'minutes' } },
        },
        items: [
          q.uncached.selectItem(expression),
          q.uncached.selectItem(
            q.uncached.scalarSubquery(
              q.uncached.select({
                context: { resolution: { interval: { value: 5, unit: 'minutes' } } },
                items: [q.uncached.selectItem(expression)],
              }),
            ),
          ),
        ],
      });
    const rendered = dialect.render(query(bound), { levels: true });
    expect(rendered).toEqual(
      dialect.render(
        query(
          q.uncached.call('plus', [
            q.uncached.number(1),
            q.uncached.timeInterval(q.uncached.number(60_000)),
          ]),
        ),
        {
          levels: true,
        },
      ),
    );
    expect(rendered.sql).toBe('SELECT plus(1, 60000), (SELECT plus(1, 60000))');
  });

  it('chooses EXISTS syntax from the bound argument and preserves binary lowering', () => {
    const exists = q.template({ source: 'expression' }, ({ source }, tq) =>
      tq.call('exists', [source]),
    );
    const binary = q.template({ source: 'expression' }, ({ source }, tq) =>
      tq.binary(source, { and: {} }, tq.bool(true)),
    );
    const subquery = q.uncached.scalarSubquery(select(q.uncached.number(1)));
    const conjunction = q.uncached.binary(
      q.uncached.ident('a'),
      { and: {} },
      q.uncached.ident('b'),
    );
    for (const [bound, ordinary] of [
      [exists.bind({ source: subquery }), q.uncached.call('exists', [subquery])],
      [
        exists.bind({ source: q.uncached.ident('n') }),
        q.uncached.call('exists', [q.uncached.ident('n')]),
      ],
      [
        binary.bind({ source: conjunction }),
        q.uncached.binary(conjunction, { and: {} }, q.uncached.bool(true)),
      ],
    ] as const) {
      expect(dialect.render(bound)).toEqual(dialect.render(ordinary));
    }
  });

  it('produces the same aggregate facts and in-memory plan as its expression', () => {
    const template = q.template({ source: 'identifier' }, ({ source }, tq) =>
      tq.encodeRouteSegment(source),
    );
    const bound = template.bind({ source: q.uncached.ident('n') });
    const schemas = new Map([
      [
        't',
        {
          columns: new Set(['n']),
          unorderable: new Set<string>(),
          scalar_types: new Map([['n', scalarValueType('string', false)]]),
        },
      ],
    ]);
    const query = (expression: QueryExpressionNode) =>
      q.uncached.select({
        from: q.uncached.ident('t'),
        items: [
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(expression),
            q.uncached.unqualifiedIdentifier('result'),
          ),
        ],
      });
    const { plan } = planInMemoryQuery(query(bound), schemas, {}, dialect);
    expect('in_memory' in plan).toBe(true);
    expect(plan).toEqual(
      planInMemoryQuery(
        query(q.uncached.encodeRouteSegment(q.uncached.ident('n'))),
        schemas,
        {},
        dialect,
      ).plan,
    );
    const aggregate = q.template({ source: 'identifier' }, ({ source }, tq) =>
      tq.aggregate('sum', { expressions: [source] }),
    );
    const summed = aggregate.bind({ source: q.uncached.ident('n') });
    expect(expressionFacts(summed, dialect.context)).toEqual(
      expressionFacts(
        q.uncached.aggregate('sum', { expressions: [q.uncached.ident('n')] }),
        dialect.context,
      ),
    );
    expect(expressionFacts(summed, dialect.context).aggregate).toBe(true);
  });
});
