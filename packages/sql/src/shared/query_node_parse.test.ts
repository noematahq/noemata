import { describe, expect, test } from 'vitest';
import { q, type QueryNode, type QueryRenderContext, type QuerySyntaxNode } from './query_node.ts';
import type { QueryDialect } from './query_dialect.ts';
import { orderByAllSort } from './order_by_all.ts';
import { derivedDialect, StructuralDialect, structuralDialect } from './compile/test_dialect.ts';
import { NodeRead } from './node_read.ts';
import { ParsedByOtherDialectError } from './parsed_by_other_dialect_error.ts';

const CONTEXT: QueryRenderContext = { timerange: { start: 1, end: 2 }, resolution: 'low' };

/** Test dialect that reads every statement as `node` and other text as the name it spells. */
function readingAs(node: QueryNode): QueryDialect {
  const read = (position: string, text: string): QueryNode =>
    position === 'statement' ? node : q.uncached.ident(text);
  return derivedDialect(structuralDialect, {
    readSyntax: (syntax) => ({ node: read(syntax.position, syntax.text) }),
    parseSyntax: (leaf: QuerySyntaxNode) => read(leaf.body.syntax.position, leaf.text),
  });
}

/** Test dialect that reads every statement as `SELECT 1`. */
const readingDialect = readingAs(
  q.uncached.select({ items: [q.uncached.selectItem(q.uncached.number(1))] }),
);

describe('QuerySyntaxNode.parseStatement', () => {
  test('carries the level context a statement leaf holds onto the select it parses to', () => {
    const parsed = q.uncached.syntax
      .statement('SELECT 1 FROM t', CONTEXT)
      .parseStatement(readingDialect.context);
    expect(parsed.kind === 'select' && parsed.body.context).toEqual(CONTEXT);
  });

  test('carries the level context onto the set operation a statement leaf parses to', () => {
    const union = q.uncached.setOperation({
      left: q.uncached.select({ items: [q.uncached.selectItem(q.uncached.number(1))] }),
      operator: { union: {} },
      right: q.uncached.select({ items: [q.uncached.selectItem(q.uncached.number(2))] }),
    });
    const unionDialect = readingAs(union);
    const parsed = q.uncached.syntax
      .statement('SELECT 1 UNION ALL SELECT 2', CONTEXT)
      .parseStatement(unionDialect.context);
    expect(parsed).toEqual(q.uncached.setOperation({ ...union.body, context: CONTEXT }));
    expect(
      q.uncached.syntax
        .statement('SELECT 1 UNION ALL SELECT 2')
        .parseStatement(unionDialect.context),
    ).toBe(union);
  });

  test('keeps the statement leaf, context and all, when the dialect cannot read it', () => {
    const node = q.uncached.syntax.statement('SELECT 1', CONTEXT);
    expect(node.parseStatement(structuralDialect.context)).toBe(node);
  });

  test('keeps the parse of the first dialect that reads it, and refuses another', () => {
    const leaf = q.uncached.syntax.expression('a');
    const parsed = leaf.parse(readingDialect.context);
    const select = q.uncached.selectItem(leaf);
    expect({
      parsed: parsed.kind,
      kept: leaf.parse(readingDialect.context) === parsed && NodeRead.of(leaf).node === parsed,
      inPlace: select.parse(readingDialect.context) === select,
    }).toEqual({ parsed: 'identifier', kept: true, inPlace: true });
    expect(() => select.parse(new StructuralDialect('clickhouse').context)).toThrow(
      ParsedByOtherDialectError,
    );
  });

  test('refuses another dialect for a leaf that the first dialect could not read', () => {
    const leaf = q.uncached.syntax.expression('a');
    expect(leaf.parse(new StructuralDialect('duckdb').context)).toBe(leaf);
    expect(() => leaf.parse(readingDialect.context)).toThrow(ParsedByOtherDialectError);
  });
});

describe('QueryNodeBase.parseStatement', () => {
  test('a nested statement leaf in from and with parses in place to a select carrying its context', () => {
    const query = q.uncached.select({
      items: [q.uncached.selectStar()],
      from: q.uncached.syntax.statement('SELECT a FROM t', CONTEXT),
      with: {
        entries: [
          q.uncached.cte(
            q.uncached.unqualifiedIdentifier('c'),
            q.uncached.syntax.statement('SELECT b FROM u', CONTEXT),
          ),
        ],
      },
    });
    expect(query.parseStatement(readingDialect.context)).toBe(query);
    const from = NodeRead.of(query).optional('from')?.node;
    expect(from !== undefined && from.kind === 'select' && from.body.context).toEqual(CONTEXT);
    const entry = query.body.with?.entries[0];
    const body =
      entry !== undefined && entry.kind === 'cte' ? NodeRead.of(entry.body.body).node : undefined;
    expect(body !== undefined && body.kind === 'select' && body.body.context).toEqual(CONTEXT);
  });

  test('leaves the ORDER BY ALL sort as the clause rather than reading it as a name', () => {
    const query = q.uncached.select({
      items: [q.uncached.selectStar()],
      from: q.uncached.ident('t'),
      order_by: [orderByAllSort()],
    });
    const parsed = query.parseStatement(structuralDialect.context);
    expect(parsed.kind === 'select' && parsed.body.order_by).toEqual([orderByAllSort()]);
  });

  test('keeps every select item, parsing the text of a leaf in place', () => {
    const query = q.uncached.select({
      items: [
        q.uncached.selectItem(q.uncached.ident('a')),
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(q.uncached.number(1)),
          q.uncached.unqualifiedIdentifier('one'),
        ),
        q.uncached.selectItem(q.uncached.syntax.expression('b')),
      ],
      from: q.uncached.ident('t'),
    });
    expect(query.parseStatement(readingDialect.context)).toBe(query);
    const text = query.body.items[2];
    const expression = text?.kind === 'select_item' ? text.body.expression : undefined;
    expect(expression === undefined ? undefined : NodeRead.of(expression).node.kind).toBe(
      'identifier',
    );
  });
});

describe('QueryNodeBase.parse', () => {
  test('is its own parse, with or without text, and keys as the structure its text reads as', () => {
    const naming = readingAs(q.uncached.select({ items: [] }));
    const text = q.uncached.binary(
      q.uncached.syntax.expression('a'),
      { add: {} },
      q.uncached.number(1),
    );
    const plain = q.uncached.binary(q.uncached.ident('a'), { add: {} }, q.uncached.number(1));
    const unread = text.structuralKey;
    expect({
      kept: text.parse(naming.context) === text,
      reduced: text.structuralKey === plain.structuralKey,
      unread: unread === plain.structuralKey,
      own: plain.parse(naming.context) === plain,
    }).toEqual({ kept: true, reduced: true, unread: false, own: true });
  });
});
