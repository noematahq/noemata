import { describe, expect, it } from 'vitest';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  type ParseCount,
} from '@noemata/sql/node_accounting.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import { QuerySyntax, type QuerySyntaxPosition } from '@noemata/sql/query_syntax.ts';
import { clickhouseDialect } from './dialect.ts';
import { FormatClauseError } from './format_clause_error.ts';
import { parseSyntaxTree, type ClickHousePositionTrees } from './syntax_trees.ts';
import { readClickHouseSyntax, reduceSyntaxTree } from './syntax_reading.ts';

/** The parses `run` records, by position. Each test uses texts no other test parses. */
function parsesOf(run: () => void): ParseCount[] {
  const accounting = enableNodeAccounting();
  try {
    run();
    return accounting.report().parses;
  } finally {
    disableNodeAccounting();
  }
}

/** The node `syntax` reads to, or its failure without the reason. */
function reading(syntax: QuerySyntax): QueryNode | { offset: number } {
  const read = readClickHouseSyntax(syntax);
  return 'node' in read ? read.node : { offset: read.unreadable.offset };
}

const POSITIONS: readonly (readonly [QuerySyntaxPosition, string])[] = [
  ['expression', 'syntax_reading_a + 1'],
  ['relation', 'syntax_reading_f(1)'],
  ['from_clause', 'db.syntax_reading_t AS x'],
  ['statement', 'SELECT syntax_reading_a FROM t'],
  ['select_item', 'syntax_reading_a AS b'],
  ['sort_item', 'syntax_reading_a DESC'],
  ['grouping_element', 'ROLLUP(syntax_reading_a, b)'],
  ['name', 'db.syntax_reading_t'],
];

describe('readClickHouseSyntax', () => {
  it('reads each position with its grammar and reduces it to that position’s node', () => {
    const read = Object.fromEntries(
      POSITIONS.map(([position, sql]) => [position, reading(new QuerySyntax(position, sql, null))]),
    );
    expect(read).toEqual({
      expression: q.uncached.binary(
        q.uncached.ident('syntax_reading_a'),
        { add: {} },
        q.uncached.number('1'),
      ),
      relation: q.uncached.tableFunction('syntax_reading_f', [q.uncached.number('1')]),
      from_clause: q.uncached.aliasedRelation(
        q.uncached.ident(['db', 'syntax_reading_t']),
        q.uncached.unqualifiedIdentifier('x'),
      ),
      statement: q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.ident('syntax_reading_a'))],
        from: q.uncached.ident('t'),
      }),
      select_item: q.uncached.aliasedSelectItem(
        q.uncached.selectItem(q.uncached.ident('syntax_reading_a')),
        q.uncached.unqualifiedIdentifier('b'),
      ),
      sort_item: q.uncached.sort(q.uncached.ident('syntax_reading_a'), { direction: { desc: {} } }),
      grouping_element: q.uncached.rollup([
        q.uncached.ident('syntax_reading_a'),
        q.uncached.ident('b'),
      ]),
      name: q.uncached.ident(['db', 'syntax_reading_t']),
    });
  });

  it('builds the reading of an interned syntax with the cached constructors', () => {
    const syntax = q.cached.syntax.of('expression', 'syntax_reading_cached + 1');
    expect(reading(syntax)).toBe(
      q.cached.binary(q.cached.ident('syntax_reading_cached'), { add: {} }, q.cached.number('1')),
    );
  });

  it('keeps the failure of text that does not parse in its position', () => {
    const failed = Object.fromEntries(
      (
        [
          ['expression', 'syntax_reading_a +'],
          ['relation', 'syntax_reading_t AS x'],
          ['from_clause', 'syntax_reading_t JOIN'],
          ['statement', 'syntax_reading_a'],
          ['sort_item', 'syntax_reading_a, b'],
          ['grouping_element', 'syntax_reading_a, b'],
          ['name', 'syntax_reading_a + 1'],
        ] as const
      ).map(([position, sql]) => [position, reading(new QuerySyntax(position, sql, null))]),
    );
    expect(failed).toEqual({
      expression: { offset: 18 },
      relation: { offset: 17 },
      from_clause: { offset: 21 },
      statement: { offset: 0 },
      sort_item: { offset: 16 },
      grouping_element: { offset: 16 },
      name: { offset: 17 },
    });
  });

  it('throws for a statement that parses but fails the statement checks', () => {
    expect(() =>
      readClickHouseSyntax(new QuerySyntax('statement', 'SELECT 1 FORMAT JSON', null)),
    ).toThrow(FormatClauseError);
  });

  it('keeps a name with an unbound identifier placeholder as its leaf', () => {
    expect({
      interned: reading(q.cached.syntax.of('name', '{syntax_reading_t:Identifier}')),
      uncached: reading(new QuerySyntax('name', '{syntax_reading_t:Identifier}', null)),
    }).toEqual({
      interned: q.cached.syntax.name('{syntax_reading_t:Identifier}'),
      uncached: q.uncached.syntax.name('{syntax_reading_t:Identifier}'),
    });
    expect(reading(q.cached.syntax.of('name', '{syntax_reading_t:Identifier}'))).toBe(
      q.cached.syntax.name('{syntax_reading_t:Identifier}'),
    );
  });

  it('reads an unbound placeholder of a logical type as a placeholder node', () => {
    expect(reading(new QuerySyntax('expression', '{syntax_reading_n:Int64}', null))).toEqual(
      q.uncached.placeholder('syntax_reading_n', 'int64'),
    );
  });

  it('parses a text once under the dialect, also when its reading failed', () => {
    const readable = q.cached.syntax.of('expression', 'syntax_reading_once + 1');
    const unreadable = q.cached.syntax.of('expression', 'syntax_reading_once +');
    const readings: unknown[] = [];
    expect(
      parsesOf(() => {
        for (let i = 0; i < 2; i++) {
          readings.push(clickhouseDialect.readSyntax(readable));
          readings.push(clickhouseDialect.readSyntax(unreadable));
          clickhouseDialect.parseSyntax(q.cached.syntax.expression(unreadable.text));
          clickhouseDialect.parseSyntax(
            q.cached.syntax.expression({ sql: unreadable.text, parameters: { a: 1 } }),
          );
        }
      }),
    ).toEqual([{ position: 'expression', parses: 2, repeats: 0 }]);
    expect({
      same: readings[0] === readings[2] && readings[1] === readings[3],
      known: unreadable.knownReading('clickhouse'),
    }).toEqual({
      same: true,
      known: { unreadable: { reason: expect.any(String), offset: 21, source: unreadable.text } },
    });
  });
});

describe('reduceSyntaxTree', () => {
  /** The node of `sql`'s tree in `position`, reduced uncached with `nameLeaf` for a name. */
  const reduce = (position: QuerySyntaxPosition, sql: string, nameLeaf: () => QueryNode) => {
    const tree = parseSyntaxTree(position, sql);
    if ('failure' in tree) {
      throw new Error(`${sql} does not parse as ${position}`);
    }
    return reduceSyntaxTree(
      position,
      tree.tree as ClickHousePositionTrees[QuerySyntaxPosition],
      { build: q.uncached },
      nameLeaf,
    );
  };

  it('reduces the tree of each position, building a name leaf only for an unbound name', () => {
    const leaves: string[] = [];
    const nameLeaf = (sql: string) => () => {
      leaves.push(sql);
      return q.uncached.syntax.name(sql);
    };
    const reduced = Object.fromEntries(
      POSITIONS.map(([position, sql]) => [position, reduce(position, sql, nameLeaf(sql))]),
    );
    const unbound = reduce('name', '{t:Identifier}', nameLeaf('{t:Identifier}'));
    expect({ reduced, unbound, leaves }).toEqual({
      reduced: Object.fromEntries(
        POSITIONS.map(([position, sql]) => [
          position,
          reading(new QuerySyntax(position, sql, null)),
        ]),
      ),
      unbound: q.uncached.syntax.name('{t:Identifier}'),
      leaves: ['{t:Identifier}'],
    });
  });

  it('binds placeholder values passed in the options', () => {
    const tree = parseSyntaxTree('sort_item', '{syntax_reading_v:Int64} DESC');
    if ('failure' in tree) {
      throw new Error('expected a sort item');
    }
    expect(
      reduceSyntaxTree(
        'sort_item',
        tree.tree,
        { build: q.uncached, parameters: { syntax_reading_v: 3 } },
        () => {
          throw new Error('not a name');
        },
      ),
    ).toEqual(
      q.uncached.sort(q.uncached.param('syntax_reading_v', 3, 'int64'), {
        direction: { desc: {} },
      }),
    );
  });
});
