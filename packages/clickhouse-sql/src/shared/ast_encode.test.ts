import { describe, expect, it } from 'vitest';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { AST_FLAG_HOLE, AST_FLAG_PARAMETER } from '@noemata/sql/ast/ast_words.ts';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import { createRegionOf, regionBuffers } from '@noemata/sql/ast/testing/plain_region.ts';
import type { ClickHouseNode } from './ast.ts';
import { decodeAST, encodeAST, encodeASTRoot } from './ast_encode.ts';
import { AST_FLAG_AGGREGATE, AST_FLAG_SUBQUERY, AST_FLAG_WINDOW } from './ast_flags.ts';
import { SQLParseError } from './parse_error.ts';
import { parse, parseExpression } from './parser.ts';
import { noemataStatements, verifiedRoundTrips } from './testing/fixtures.ts';
import { withoutSpans } from './testing/without_spans.ts';

/** The trees of the corpus statements that parse. */
function corpusTrees(): ClickHouseNode[] {
  const statements = [
    ...noemataStatements(),
    ...verifiedRoundTrips().flatMap(({ original, printed }) => [original, printed]),
  ];
  return statements.flatMap((sql) => {
    try {
      return [parse(sql)];
    } catch (error) {
      if (SQLParseError.is(error)) {
        return [];
      }
      throw error;
    }
  });
}

describe.each([
  { memory: 'SharedArrayBuffer', shared: true },
  { memory: 'ArrayBuffer', shared: false },
])('encodeAST into a region of $memory chunks', ({ shared }) => {
  it('decodes every corpus tree to the tree without its spans', () => {
    using region = createRegionOf(shared, false);
    const writer = new ASTWriter(region);
    const trees = corpusTrees();
    expect(trees.length).toBeGreaterThan(2800);
    const fragments = trees.map((tree) => encodeAST(writer, tree));
    // Decoded after every fragment is written: a later fragment moves no earlier one.
    for (let index = 0; index < trees.length; index++) {
      expect(decodeAST(fragments[index]!, [region])).toEqual(withoutSpans(trees[index]));
    }
    expect(regionBuffers(region).every((buffer) => buffer instanceof ArrayBuffer)).toBe(!shared);
  });
});

describe('encodeAST', () => {
  it('writes the trees of the other root kinds', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const sort = { expression: { identifier: { parts: ['a'] } }, direction: 'desc' };
    const withItem = { scalar: { expression: { number: { text: '1' } }, alias: 'one' } };
    const window = { name: 'w', spec: { partition_by: [{ identifier: { parts: ['a'] } }] } };
    const grouping = { grouping_sets: [[{ identifier: { parts: ['a'] } }], []] };
    const name = { parts: ['db', { name: 'table', type: 'Identifier' }] };
    expect({
      sort: decodeAST(encodeASTRoot(writer, 'sort', sort), [region]),
      withItem: decodeAST(encodeASTRoot(writer, 'with_item', withItem), [region]),
      window: decodeAST(encodeASTRoot(writer, 'named_window', window), [region]),
      grouping: decodeAST(encodeASTRoot(writer, 'grouping_element', grouping), [region]),
      name: decodeAST(encodeASTRoot(writer, 'name', name), [region]),
    }).toEqual({ sort, withItem, window, grouping, name });
  });

  it('sets the flags of what a fragment holds', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const flags = (sql: string) => {
      const set = encodeAST(writer, parseExpression(sql)).flags;
      return {
        aggregate: (set & AST_FLAG_AGGREGATE) !== 0,
        window: (set & AST_FLAG_WINDOW) !== 0,
        subquery: (set & AST_FLAG_SUBQUERY) !== 0,
        parameter: (set & AST_FLAG_PARAMETER) !== 0,
        hole: (set & AST_FLAG_HOLE) !== 0,
      };
    };
    // Text that was not parsed is not scanned, so a brace counts as a parameter.
    const raw = (sql: string) =>
      (encodeAST(writer, { raw: { sql } }).flags & AST_FLAG_PARAMETER) !== 0;
    expect([raw('f(x)'), raw('f({a:Int64})')]).toEqual([false, true]);
    const none = {
      aggregate: false,
      window: false,
      subquery: false,
      parameter: false,
      hole: false,
    };
    expect({
      scalar: flags('lower(a) = 1'),
      // A named parameter is a parameter whether or not a composition gives it a position.
      named: flags('lower(a) = {name:String}'),
      identifier: flags('{column:Identifier} + 1'),
      aggregate: flags('1 + sumIf(a, b > 0)'),
      distinct: flags('toString(DISTINCT a)'),
      window: flags('row_number() OVER (ORDER BY a)'),
      windowAggregate: flags('sum(a) OVER w'),
      subquery: flags('a IN (SELECT max(b) FROM t)'),
    }).toEqual({
      scalar: none,
      named: { ...none, parameter: true },
      identifier: { ...none, parameter: true },
      aggregate: { ...none, aggregate: true },
      distinct: { ...none, aggregate: true },
      window: { ...none, window: true },
      windowAggregate: { ...none, window: true },
      subquery: { ...none, aggregate: true, subquery: true },
    });
  });
});
