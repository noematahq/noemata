import { describe, expect, it } from 'vitest';
import { derivedDialect, structuralDialect } from './compile/test_dialect.ts';
import type { SQLPlaceholder } from './placeholders.ts';
import { q } from './query_node.ts';

/** `{name:Type}` placeholders found by a pattern, standing in for a dialect's lexer. */
function scanText(sql: string): readonly SQLPlaceholder[] {
  return [...sql.matchAll(/\{(\w+):(\w+)\}/g)].map((match) => ({
    name: match[1]!,
    type: match[2]!,
    start: match.index,
    end: match.index + match[0].length,
  }));
}

const dialect = derivedDialect(structuralDialect, { scanPlaceholders: scanText });

/** An equality whose right operand is a slot. */
const EQUALS = q.template('expression', { value: 'expression' }, ({ value }, tq) =>
  tq.binary(tq.ident('x'), { equal: {} }, value),
);

describe('freePlaceholders', () => {
  it('reads placeholder nodes, interval placeholders, and the text placeholders a leaf does not bind, once per name', () => {
    const node = q.uncached.binary(
      q.uncached.binary(
        q.uncached.placeholder('a', 'int64'),
        { add: {} },
        q.uncached.intervalPlaceholder('n', 'minute'),
      ),
      { and: {} },
      q.uncached.binary(
        q.uncached.syntax.expression({
          sql: 'x = {b:String} AND y = {c:String}',
          parameters: { c: 'bound' },
        }),
        { and: {} },
        q.uncached.binary(
          q.uncached.param('p', 1, 'int64'),
          { equal: {} },
          q.uncached.placeholder('a', 'int64'),
        ),
      ),
    );
    expect(node.freePlaceholders(dialect)).toEqual([
      { name: 'a', type: 'BIGINT' },
      { name: 'n', type: 'INTEGER' },
      { name: 'b', type: 'String' },
    ]);
  });

  it('reads a slot value through the invocation around it', () => {
    const bound = EQUALS.bind({ value: q.uncached.placeholder('d', 'string') });
    expect(bound.freePlaceholders(dialect)).toEqual([{ name: 'd', type: 'VARCHAR' }]);
  });

  it('is empty for a tree without placeholders', () => {
    expect(q.uncached.ident('x').freePlaceholders(dialect)).toEqual([]);
  });
});

describe('syntaxPlaceholders', () => {
  it('scans a syntax once per dialect', () => {
    let scans = 0;
    const counting = derivedDialect(structuralDialect, {
      scanPlaceholders: (sql) => {
        scans++;
        return scanText(sql);
      },
    });
    const { syntax } = q.uncached.syntax.expression({ sql: 'x = {b:String}' }).body;
    expect(counting.syntaxPlaceholders(syntax)).toEqual(scanText('x = {b:String}'));
    expect(counting.syntaxPlaceholders(syntax)).toBe(counting.syntaxPlaceholders(syntax));
    expect(scans).toBe(1);
  });
});
