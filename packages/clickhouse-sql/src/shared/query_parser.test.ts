import { expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { classifyTableScalars } from '@noemata/sql/compile/table_scalars.ts';
import { expressionFacts } from '@noemata/sql/compile/expression_facts.ts';
import { freeNames, levelReferences } from '@noemata/sql/compile/references.ts';
import { ClickHouseDialect, clickhouseDialect } from './dialect.ts';

test('analysis and rendering share expression syntax across dialect instances', () => {
  const expression = q.cached.syntax.expression('Duration / 1000000');
  const first = expression.parse(clickhouseDialect.context);
  expect(expression.parse(new ClickHouseDialect().context)).toBe(first);
  expect(clickhouseDialect.render(expression)).toEqual(clickhouseDialect.render(first));
});

test('qualified SQL and exact identifier names retain different meanings', () => {
  expect(clickhouseDialect.render(q.cached.syntax.expression('metrics.`foo.bar`')).sql).toBe(
    'metrics.`foo.bar`',
  );
  expect(clickhouseDialect.render(q.uncached.ident('metrics.foo')).sql).toBe('`metrics.foo`');
});

test('unreadable expression text survives repeated analysis and rendering', () => {
  const expression = q.uncached.syntax.expression('vendor syntax (');
  const parsed = expression.parse(clickhouseDialect.context);
  expect(parsed).toBe(expression);
  expect(parsed.parse(clickhouseDialect.context)).toBe(parsed);
  expect(clickhouseDialect.render(expression).sql).toBe('vendor syntax (');
});

test('unreadable expression text is not interpreted by structural analysis', () => {
  const expression = q.uncached.syntax.expression('a + 1 +');
  const parsed = expression.parse(clickhouseDialect.context);
  expect(clickhouseDialect.canonicalExpression(parsed)).toEqual(parsed);
  expect(
    freeNames(
      levelReferences(
        q.uncached.call('abs', [parsed]).parse(clickhouseDialect.context),
        clickhouseDialect.context,
      ),
    ),
  ).toBeUndefined();
  if (!(parsed.kind === 'syntax')) {
    throw new Error('Expected unreadable text');
  }
  expect(clickhouseDialect.textFacts(parsed)).toMatchObject({
    names: new Set(['a', '+', '1']),
    tables: undefined,
  });
  expect(clickhouseDialect.textFacts(q.uncached.syntax.expression('a + 1'))?.tables).toEqual(
    new Set(),
  );
  expect(
    clickhouseDialect.render(q.uncached.binary(parsed, { multiply: {} }, q.uncached.number(2))).sql,
  ).toBe('(a + 1 +) * 2');
});

test('runtime string values cannot change an expression into SQL syntax', () => {
  const value = "x'); DROP TABLE metrics; --";
  const rendered = clickhouseDialect.render(
    q.uncached.binary(q.uncached.ident('Name'), { equal: {} }, q.uncached.string(value)),
  );
  expect(clickhouseDialect.parseExpressionOrThrow(q.uncached, rendered.sql)).toEqual(
    clickhouseDialect.parseExpressionOrThrow(q.uncached, "Name = 'x\\'); DROP TABLE metrics; --'"),
  );
});

test('fresh document wrappers and legacy parsing share syntax and syntax facts', () => {
  const first = q.cached.syntax
    .expression('sum(SharedCacheValue)')
    .parse(clickhouseDialect.context);
  const second = q.cached.syntax
    .expression('sum(SharedCacheValue)')
    .parse(clickhouseDialect.context);
  expect(second).toBe(first);
  expect(clickhouseDialect.parseExpressionOrThrow(q.uncached, 'sum(SharedCacheValue)')).toBe(first);
  expect(expressionFacts(second, clickhouseDialect.context)).toEqual(
    expressionFacts(first, clickhouseDialect.context),
  );
});

test('shared syntax never captures bound values or identifier substitutions', () => {
  const first = clickhouseDialect.parseExpressionOrThrow(
    q.uncached,
    '{name:Identifier} + {value:Int64}',
    {
      name: 'A',
      value: 1,
    },
  );
  const second = clickhouseDialect.parseExpressionOrThrow(
    q.uncached,
    '{name:Identifier} + {value:Int64}',
    {
      name: 'B',
      value: 2,
    },
  );
  expect(clickhouseDialect.render(first)).not.toEqual(clickhouseDialect.render(second));
  expect(clickhouseDialect.render(first).sql).toContain('A');
  expect(clickhouseDialect.render(second).sql).toContain('B');
});

test('shared syntax resolves against each view scalar graph independently', () => {
  const shared = q.cached.syntax.expression('SharedBinding + 1').parse(clickhouseDialect.context);
  const classify = (body: typeof shared) =>
    classifyTableScalars(
      q.cached,
      't',
      new Map([
        ['SharedBinding', { body, derived: false, internal: false }],
        ['Result', { body: shared, derived: false, internal: false }],
      ]),
      clickhouseDialect,
    );
  const row = classify(q.uncached.ident('PhysicalValue'));
  const aggregate = classify(
    q.uncached.aggregate('sum', { expressions: [q.uncached.ident('PhysicalValue')] }),
  );
  expect({ row: row.scalars.has('Result'), aggregate: aggregate.aggregates.has('Result') }).toEqual(
    { row: true, aggregate: true },
  );
  expect(classify(q.uncached.ident('PhysicalValue'))).toEqual(row);
});
