import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { tableIdentifiers } from '@noemata/sql/compile/assembly.ts';
import { compileQuery } from '@noemata/sql/compile/compile_query.ts';
import type { LevelPosition } from '@noemata/sql/compile/template_levels.ts';
import type { ViewSpec, ViewTableSpec } from '@noemata/sql/compile/view_spec.ts';
import { clickhouseDialect as dialect } from './dialect.ts';

const spec: ViewSpec = {
  tables: { size: 0, keys: () => [], get: () => undefined, declaring: () => [] },
  scalars: new Map(),
  aggregating: new Set(),
  hidden: new Set(),
  parameters: {},
  build: testInterning.cached,
};

describe('fully bound statement templates', () => {
  it('composes relations and variable projections before compilation', () => {
    const filtered = q.template(
      'relation',
      { source: 'relation', predicate: 'expression' },
      ({ source, predicate }, tq) =>
        tq.select({ items: [tq.selectStar()], from: source, where: predicate }),
    );
    const projection = q.template(
      'statement',
      { source: 'relation', columns: { list: 'select_item' }, predicate: 'expression' },
      ({ source, columns, predicate }, tq) =>
        tq.select({ items: columns, from: filtered.compose({ source, predicate }) }),
    );
    const instance = projection.prepare();
    for (const value of [1, 2]) {
      const source = q.uncached.ident('events');
      const predicate = q.uncached.binary(
        q.uncached.ident('n'),
        { greater_than: {} },
        q.uncached.number(value),
      );
      const columns = [
        q.uncached.selectItem(q.uncached.ident('n')),
        q.uncached.selectItem(q.uncached.number(value)),
      ];
      const bound = instance.bind({ source, predicate, columns });
      const ordinary = q.uncached.select({
        items: columns,
        from: q.uncached.select({
          items: [q.uncached.selectStar()],
          from: source,
          where: predicate,
        }),
      });
      expect(dialect.render(bound)).toEqual(dialect.render(ordinary));
      expect(dialect.render(compileQuery(bound, spec, dialect))).toEqual(
        dialect.render(compileQuery(ordinary, spec, dialect)),
      );
    }
  });

  it('composes independent instances and retains each execution', () => {
    const definition = q.template('statement', { value: 'number' }, ({ value }, tq) =>
      tq.select({ items: [tq.selectItem(value)] }),
    );
    const left = definition.prepare();
    const right = definition.prepare();
    const union = q.template(
      'statement',
      { left: 'statement', right: 'statement' },
      ({ left, right }, tq) =>
        tq.setOperation({ left, right, operator: { union: {} }, quantifier: { all: {} } }),
    );
    const first = union.bind({
      left: left.bind({ value: q.uncached.number(1) }),
      right: right.bind({ value: q.uncached.number(2) }),
    });
    const second = union.bind({
      left: left.bind({ value: q.uncached.number(3) }),
      right: right.bind({ value: q.uncached.number(4) }),
    });
    expect([first, second, first].map((node) => dialect.render(node).sql)).toEqual([
      'SELECT 1 UNION ALL SELECT 2',
      'SELECT 3 UNION ALL SELECT 4',
      'SELECT 1 UNION ALL SELECT 2',
    ]);
  });

  it('binds correlated reference expressions without replacing outer row values', () => {
    const inner = q.template('statement', { outer: 'identifier' }, ({ outer }, tq) =>
      tq.select({
        items: [tq.selectItem(tq.call('max', [tq.ident(['i', 'value'])]))],
        from: tq.aliasedRelation(tq.ident('events'), q.uncached.unqualifiedIdentifier('i')),
        where: tq.binary(tq.ident(['i', 'ServiceName']), { equal: {} }, outer),
      }),
    );
    const query = (alias: string) =>
      q.uncached.select({
        items: [
          q.uncached.selectItem(
            q.uncached.scalarSubquery(
              inner.bind({ outer: q.uncached.ident([alias, 'ServiceName']) }),
            ),
          ),
        ],
        from: q.uncached.aliasedRelation(
          q.uncached.ident('services'),
          q.uncached.unqualifiedIdentifier(alias),
        ),
      });
    expect([query('a'), query('b')].map((node) => dialect.render(node).sql)).toEqual([
      'SELECT (SELECT max(i.value) FROM events AS i WHERE i.ServiceName = a.ServiceName) FROM services AS a',
      'SELECT (SELECT max(i.value) FROM events AS i WHERE i.ServiceName = b.ServiceName) FROM services AS b',
    ]);
  });

  it('keeps native spelling and JSON payloads opaque to template substitution', () => {
    const payload = [{ kind: 'template_slot', body: { index: 0 } }];
    const argument = q.uncached.param('p', payload, 'json');
    const template = q.template('statement', { value: 'expression' }, ({ value }, tq) =>
      tq.select({ items: [tq.selectItem(value)] }),
    );
    const bound = template.bind({ value: argument });
    expect(dialect.render(bound)).toEqual(
      dialect.render(q.uncached.select({ items: [q.uncached.selectItem(argument)] })),
    );
    expect(dialect.render(bound).parameters).toEqual({ qp0: payload });
  });
});

describe('statement templates with nested levels', () => {
  const events: ViewTableSpec = {
    ...tableIdentifiers(q.cached, 'events', 'otel_events'),
    scalars: new Map(),
    aggregates: new Map(),
  };
  const view: ViewSpec = {
    ...spec,
    tables: {
      size: 1,
      keys: () => ['events'],
      get: (alias) => (alias === 'events' ? events : undefined),
      declaring: () => [],
    },
  };
  const alias = (name: string) => q.uncached.unqualifiedIdentifier(name);
  const template = q.template(
    'statement',
    { items: { list: 'select_item' }, context: 'context', inner: 'context', limit: 'number' },
    ({ items, context, inner, limit }, tq) => {
      const read = () => tq.select({ items, from: tq.ident('events'), context: inner });
      return tq.select({
        items: [tq.selectStar()],
        from: tq.join({
          inner: {
            left: tq.aliasedRelation(read(), alias('a')),
            right: tq.aliasedRelation(
              tq.setOperation({
                left: read(),
                right: read(),
                operator: { union: {} },
                quantifier: { all: {} },
                context: inner,
              }),
              alias('b'),
            ),
            condition: {
              on: tq.binary(tq.ident(['a', 'n']), { equal: {} }, tq.ident(['b', 'n'])),
            },
          },
        }),
        fetch: { count: limit },
        context,
      });
    },
  );

  it('prepares a level slot for each nested level with the template', () => {
    const positions = (levels: readonly LevelPosition[]): unknown[] =>
      levels.map((level) => ({ arm: level.arm, children: positions(level.children) }));
    expect(positions(template.levels!.levels)).toEqual([
      { arm: false, children: [] },
      {
        arm: false,
        children: [
          { arm: true, children: [] },
          { arm: true, children: [] },
        ],
      },
    ]);
  });

  it('compiles an invocation into one invocation of the level template', () => {
    const bound = template.bind({
      items: [q.uncached.selectItem(q.uncached.ident('n'))],
      context: {},
      inner: {},
      limit: q.uncached.number(5),
    });
    const options = { levels: () => view };
    const compiled = compileQuery(bound, view, dialect, options);
    expect(QueryInvocationNode.is(compiled) && compiled.template).toBe(template.levels!.template);
    // The same statement as a tree compiles through the level mapper.
    const tree = template.boundRoot((bound as QueryInvocationNode).arguments) as QueryNode;
    expect(dialect.render(compiled)).toEqual(
      dialect.render(compileQuery(tree, view, dialect, options)),
    );
    // Each arm compiled with the view's entries is isolated in a derived table.
    expect(dialect.render(compiled).sql).toBe(
      'SELECT * FROM (WITH events AS (SELECT n FROM otel_events) SELECT * FROM (SELECT n FROM events)) AS a ' +
        'INNER JOIN (SELECT * FROM (WITH events AS (SELECT n FROM otel_events) SELECT * FROM (SELECT n FROM events)) ' +
        'UNION ALL SELECT * FROM (WITH events AS (SELECT n FROM otel_events) SELECT * FROM (SELECT n FROM events))) AS b ' +
        'ON a.n = b.n LIMIT 5',
    );
  });

  it('composes a compiled level and the levels nested in it over one body fragment each', () => {
    const nesting = q.template(
      'statement',
      {
        items: { list: 'select_item' },
        label: 'select_item',
        context: 'context',
        inner: 'context',
      },
      ({ items, label, context, inner }, tq) =>
        tq.select({
          items: [tq.selectStar(), label],
          from: tq.select({ items, from: tq.ident('events'), context: inner }),
          context,
        }),
    );
    const options = { levels: () => view };
    const compiled = (column: string, label: string) =>
      compileQuery(
        nesting.bind({
          items: [q.uncached.selectItem(q.uncached.ident(column))],
          label: q.uncached.selectItemAs('label', q.uncached.string(label)),
          context: {},
          inner: {},
        }),
        view,
        dialect,
        options,
      );
    const statements = [compiled('n', 'a'), compiled('m', 'b')];
    const levels = nesting.levels!;
    const sql = statements.map((statement) => dialect.render(statement).sql);
    const root = levels.template.keptBody('clickhouse');
    const position = levels.levels[0]!.template.keptBody('clickhouse');
    const again = statements.map((statement) => dialect.render(statement).sql);
    expect({
      // Each kept body is written once, by the first statement.
      bodies: [root !== undefined, position !== undefined, root !== position],
      keptOnce: [
        levels.template.keptBody('clickhouse') === root,
        levels.levels[0]!.template.keptBody('clickhouse') === position,
      ],
      sql,
      again,
    }).toEqual({
      bodies: [true, true, true],
      keptOnce: [true, true],
      sql: [
        "SELECT *, 'a' AS label FROM (WITH events AS (SELECT n FROM otel_events) SELECT * FROM (SELECT n FROM events))",
        "SELECT *, 'b' AS label FROM (WITH events AS (SELECT m FROM otel_events) SELECT * FROM (SELECT m FROM events))",
      ],
      again: sql,
    });
  });
});

it('binds time-bucket inputs', () => {
  const template = q.template(
    { interval: 'interval_literal', timezone: 'string' },
    ({ interval, timezone }, tq) => tq.timeBucket(tq.ident('Timestamp'), interval, timezone),
  );
  const first = template.bind({
    interval: q.uncached.interval(1, 'minute'),
    timezone: q.uncached.string('UTC'),
  });
  const second = template.bind({
    interval: q.uncached.interval(5, 'minute'),
    timezone: q.uncached.string('Europe/Amsterdam'),
  });
  const render = (node: typeof first) => dialect.render(node).sql;
  expect([render(first), render(second), render(first)]).toEqual([
    "toDateTime64(toStartOfInterval(Timestamp, INTERVAL 1 MINUTE, 'UTC'), 3, 'UTC')",
    "toDateTime64(toStartOfInterval(Timestamp, INTERVAL 5 MINUTE, 'Europe/Amsterdam'), 3, 'Europe/Amsterdam')",
    "toDateTime64(toStartOfInterval(Timestamp, INTERVAL 1 MINUTE, 'UTC'), 3, 'UTC')",
  ]);
});
