import { describe, expect, test } from 'vitest';
import { QueryMeasure } from '@noemata/sql/query_measure.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { freeNames, levelReferences, referencedNames } from '@noemata/sql/compile/references.ts';
import { clickhouseDialect } from './dialect.ts';

function names(sql: string, parameters?: Record<string, unknown>): readonly string[] | undefined {
  const found = clickhouseDialect.textFacts(
    q.uncached.syntax.expression({ sql, parameters: parameters ?? {} }),
  )?.free;
  return found === undefined ? undefined : [...found].sort();
}

describe('textFacts.free', () => {
  test('reads complete expressions without treating local lambda names or types as columns', () => {
    expect({
      lambda: names(
        'arrayMap((rise, seconds) -> if(seconds > 0, rise / seconds + Offset, 0), Rises, Seconds)',
      ),
      nested: names('arrayMap(x -> arrayMap(y -> x + y + Bias, Ys), Xs) + x'),
      cast: names('CAST(Value AS Decimal(18, 3)) + {offset:Float64}'),
      bound: names('{column:Identifier} + 1', { column: 'Value' }),
      quoted: names('`a.b` + "second column"'),
      window: names('lagInFrame(Value) OVER (PARTITION BY Series ORDER BY Time)'),
    }).toEqual({
      lambda: ['Offset', 'Rises', 'Seconds'],
      nested: ['Bias', 'Xs', 'Ys', 'x'],
      cast: ['Value'],
      bound: ['Value'],
      quoted: ['a.b', 'second column'],
      window: ['Series', 'Time', 'Value'],
    });
  });

  test.each([
    'Value +',
    't.Value',
    'arrayMap(x -> x.value, Values)',
    '{column:Identifier}',
    '(SELECT max(Value) FROM t)',
    'Value IN (SELECT Value FROM t)',
    'Value IN lookup',
    'Value NOT IN lookup',
    'Value GLOBAL IN lookup',
    'Value GLOBAL NOT IN lookup',
    'in(Value, lookup)',
    'notIn(Value, lookup)',
    'globalIn(Value, lookup)',
    'globalNotIn(Value, lookup)',
    'nullIn(Value, lookup)',
    'notNullIn(Value, lookup)',
    'globalNullIn(Value, lookup)',
    'globalNotNullIn(Value, lookup)',
    'inIgnoreSet(Value, lookup)',
    'globalNotNullInIgnoreSet(Value, lookup)',
    'arrayMap(x -> x IN lookup, Values)',
    'Value IN {table:Identifier}',
    '(Value AS renamed) + renamed',
    "COLUMNS('^Value')",
    '*',
    'count(*)',
    'count(DISTINCT *)',
    'countDistinct(*)',
    'uniqExact(*)',
    'uniq(*)',
    'lagInFrame(Value) OVER w',
    'lagInFrame(Value) OVER (w ORDER BY Time)',
  ])('declines unresolved scope in %s', (sql) => {
    expect(names(sql)).toBeUndefined();
  });
});

describe('referencedNames', () => {
  const reader = {
    levels: 'all',
    values: 'leaf_and_joined',
    relations: 'leaf_and_joined',
  } as const;
  const read = (node: QueryExpressionNode) =>
    [
      ...referencedNames(
        levelReferences(node.parse(clickhouseDialect.context), clickhouseDialect.context),
        clickhouseDialect.context,
        reader,
      ).names,
    ]
      .filter((name) => /^\w+$/.test(name))
      .sort();

  test('reads a lambda gap by the names it reads from its scope, not the parameters it binds', () => {
    expect(read(q.cached.syntax.expression('arrayMap(x -> x + Step, Values)'))).toEqual([
      'Step',
      'Values',
    ]);
  });

  class TextMeasure extends QueryMeasure {
    markInterned(mark: { value(value: unknown): void }): void {
      mark.value(this.operands);
    }

    readonly definition = { text: true };
    readonly operands = [
      q.cached.syntax.expression('Value'),
      q.cached.syntax.expression('lower(Host) = {host:String}'),
    ];
  }

  test('reads the parsed operands of a measure', () => {
    expect(read(q.uncached.measure(new TextMeasure()))).toEqual(['Host', 'Value']);
  });

  test('reads the operands of a measure that a template returns', () => {
    const measure = q.uncached.measure(new TextMeasure());
    const fixed = q.template({}, () => measure);
    const passThrough = q.template({ value: 'expression' }, ({ value }) => value);
    const bound = { fixed: fixed.bind({}), passThrough: passThrough.bind({ value: measure }) };
    expect({
      names: { fixed: read(bound.fixed), passThrough: read(bound.passThrough) },
      measure: { fixed: bound.fixed === measure, passThrough: bound.passThrough === measure },
      rebound: {
        fixed: fixed.bind({}) === bound.fixed,
        passThrough: passThrough.bind({ value: measure }) === bound.passThrough,
      },
    }).toEqual({
      names: { fixed: ['Host', 'Value'], passThrough: ['Host', 'Value'] },
      measure: { fixed: true, passThrough: true },
      rebound: { fixed: true, passThrough: true },
    });
  });
});

describe('freeNames', () => {
  const sorted = (names: ReadonlySet<string> | undefined) => (names ? [...names].sort() : names);
  const free = (node: QueryExpressionNode) =>
    freeNames(levelReferences(node.parse(clickhouseDialect.context), clickhouseDialect.context));

  test('reads a parsed tree and the text of the gaps it keeps', () => {
    const parsed = clickhouseDialect.parseExpressionOrThrow(
      q.uncached,
      'arrayMap(x -> x + Step, Values) + Offset',
    );
    expect({
      parsed: sorted(free(parsed)),
      authored: sorted(free(q.uncached.syntax.expression('arrayMap(x -> x + Step, Values)'))),
      lazy: sorted(free(q.cached.syntax.expression('lower(ServiceName)'))),
      rows: sorted(free(q.uncached.aggregate('count', { star: {} }))),
    }).toEqual({
      parsed: ['Offset', 'Step', 'Values'],
      authored: ['Step', 'Values'],
      lazy: ['ServiceName'],
      rows: [],
    });
  });

  test.each([
    q.uncached.ident(['t', 'Value']),
    q.uncached.aggregate('uniq', { star: {} }),
    q.uncached.call('in', [q.uncached.ident('Value'), q.uncached.ident('lookup')]),
    q.uncached.call('COLUMNS', [q.uncached.string('^Value')]),
    q.uncached.over(
      q.uncached.aggregate('max', { expressions: [q.uncached.ident('Value')] }),
      q.uncached.windowReference(q.uncached.unqualifiedIdentifier('w')),
    ),
    q.uncached.in(q.uncached.ident('Value'), {
      subquery: q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.ident('Value'))],
        from: q.uncached.ident('t'),
      }),
    }),
    q.uncached.syntax.expression('Value IN lookup'),
    q.uncached.syntax.expression('Value +'),
    clickhouseDialect.parseExpressionOrThrow(q.uncached, 'count(DISTINCT *)'),
    clickhouseDialect.parseExpressionOrThrow(q.uncached, 'countDistinct(*)'),
  ])('declines a tree whose scope cannot be read: %j', (node) => {
    expect(free(node)).toBeUndefined();
  });
});
