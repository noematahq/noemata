import { describe, expect, it } from 'vitest';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  type ParseCount,
} from '@noemata/sql/node_accounting.ts';
import {
  q,
  type QueryBuilder,
  type QueryNode,
  type QueryRenderContext,
} from '@noemata/sql/query_node.ts';
import type { QuerySyntaxPosition } from '@noemata/sql/query_syntax.ts';
import type { ClickHouseQueryExpression } from './ast.ts';
import { decodeAST } from './ast_encode.ts';
import { CLICKHOUSE_CANONICAL_RULES } from './canonical_rules.ts';
import { columnSelection } from './column_selection.ts';
import { ClickHouseDialect, clickhouseDialect } from './dialect.ts';
import { parse } from './parser.ts';
import { print } from './print.ts';
import { renderQueryNode } from './render_query_node.ts';
import { SQLParseError } from './parse_error.ts';
import { expressionReferences } from './expression_references.ts';
import {
  expressionTree,
  parseSyntaxTree,
  readSyntaxTree,
  textExpressionTree,
} from './syntax_trees.ts';
import { noemataStatements } from './testing/fixtures.ts';
import { withoutSpans } from './testing/without_spans.ts';
import { toQueryNode } from './to_query_node.ts';

const WINDOW: QueryRenderContext = { transform: { window: { value: 6, unit: 'hours' } } };
const SHIFTED: QueryRenderContext = { transform: { shift: 'previous_period' } };

/** The cached builders of the table that holds the texts the tests parse through the dialect. */
const { cached } = q.table();

/** The tree of `sql` in `position`, read through the syntax that `build` returns for the text. */
function textTree(position: QuerySyntaxPosition, sql: string, build: QueryBuilder): unknown {
  const read = readSyntaxTree(build.syntax.of(position, sql));
  if ('failure' in read) {
    throw SQLParseError.from(read.failure);
  }
  return read.tree;
}

/** Whether two trees are equal apart from their spans, which a decoded tree does not hold. */
function sameTree(left: unknown, right: unknown): boolean {
  return JSON.stringify(withoutSpans(left)) === JSON.stringify(withoutSpans(right));
}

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

describe('syntax tree facts', () => {
  it('parses an uncached leaf once for every render, and a text that does not parse once', () => {
    const statement = q.uncached.syntax.statement(
      'SELECT shared_tree_statement FROM logs WHERE x = 1',
    );
    const relation = q.uncached.select({
      items: [q.uncached.selectStar()],
      from: q.uncached.syntax.relation('shared_tree_relation AS r'),
      where: q.uncached.syntax.expression('shared_tree_expression > 1'),
    });
    const rendered: string[] = [];
    expect(
      parsesOf(() => {
        for (let i = 0; i < 2; i++) {
          rendered.push(clickhouseDialect.render(statement).sql);
          rendered.push(clickhouseDialect.render(relation).sql);
        }
      }),
    ).toEqual([
      // An uncached syntax keeps the fragment of its one parse on the instance.
      { position: 'expression', parses: 1, repeats: 0 },
      // The relation grammar reads no alias. The syntax keeps the failure as its reading.
      { position: 'relation', parses: 1, repeats: 0 },
      { position: 'statement', parses: 1, repeats: 0 },
    ]);
    expect(rendered).toEqual([
      'SELECT shared_tree_statement FROM logs WHERE x = 1',
      'SELECT * FROM shared_tree_relation AS r WHERE shared_tree_expression > 1',
      'SELECT shared_tree_statement FROM logs WHERE x = 1',
      'SELECT * FROM shared_tree_relation AS r WHERE shared_tree_expression > 1',
    ]);
  });

  it('parses a node’s text once for the text facts of every dialect instance', () => {
    const facts: unknown[] = [];
    const node = q.uncached.syntax.expression('shared_tree_facts + 1');
    expect(
      parsesOf(() => {
        for (const dialect of [new ClickHouseDialect(), new ClickHouseDialect()]) {
          const { tables, free } = dialect.textFacts(node)!;
          facts.push({ tables, free });
        }
      }),
    ).toEqual([{ position: 'expression', parses: 1, repeats: 0 }]);
    expect(facts).toEqual([
      { tables: new Set(), free: new Set(['shared_tree_facts']) },
      { tables: new Set(), free: new Set(['shared_tree_facts']) },
    ]);
  });

  it('reduces the one parse of an expression with each call’s bound values', () => {
    const sql = 'shared_tree_bound = {shared_tree_value:Int64}';
    const nodes: QueryNode[] = [];
    expect(
      parsesOf(() => {
        nodes.push(clickhouseDialect.parseExpressionOrThrow(cached, sql, { shared_tree_value: 1 }));
        nodes.push(clickhouseDialect.parseExpressionOrThrow(cached, sql, { shared_tree_value: 2 }));
        nodes.push(clickhouseDialect.parseExpressionOrThrow(cached, sql));
      }),
    ).toEqual([{ position: 'expression', parses: 1, repeats: 0 }]);
    expect(nodes.map((node) => clickhouseDialect.render(node))).toEqual([
      { sql: 'shared_tree_bound = {qp0:Int64}', parameters: { qp0: 1 } },
      { sql: 'shared_tree_bound = {qp0:Int64}', parameters: { qp0: 2 } },
      { sql },
    ]);
  });

  it('parses a statement at each call that passes level contexts, which are found by the spans of the parse', () => {
    const sql = 'SELECT a FROM (SELECT a FROM shared_tree_levels)';
    const offset = sql.indexOf('SELECT a FROM shared_tree_levels');
    const contexts: unknown[] = [];
    expect(
      parsesOf(() => {
        for (const context of [WINDOW, SHIFTED]) {
          const node = clickhouseDialect.parseOrRaw(cached, sql, undefined, [
            { offset, kind: 'select', context },
          ]);
          contexts.push(clickhouseDialect.render(node, { levels: true }).levels);
        }
      }),
    ).toEqual([{ position: 'statement', parses: 2, repeats: 1 }]);
    expect(contexts).toEqual([
      [{ offset, kind: 'select', context: WINDOW }],
      [{ offset, kind: 'select', context: SHIFTED }],
    ]);
  });

  it('reports a level for each statement leaf of one text in one render', () => {
    const levelSQL = 'SELECT a FROM shared_tree_marks';
    const level = (context: QueryRenderContext) =>
      q.uncached.aliasedRelation(
        q.uncached.syntax.statement(levelSQL, context),
        q.uncached.unqualifiedIdentifier(context === WINDOW ? 'w' : 's'),
      );
    const { sql, levels } = clickhouseDialect.render(
      q.uncached.select({
        items: [q.uncached.selectStar()],
        from: q.uncached.join({ cross: { left: level(WINDOW), right: level(SHIFTED) } }),
      }),
      { levels: true },
    );
    expect({
      sql,
      levels: levels?.map(({ offset, context }) => ({ offset, context })),
    }).toEqual({
      sql: `SELECT * FROM (${levelSQL}) AS w CROSS JOIN (${levelSQL}) AS s`,
      levels: [
        { offset: sql.indexOf(levelSQL), context: WINDOW },
        { offset: sql.lastIndexOf(levelSQL), context: SHIFTED },
      ],
    });
  });

  it('renders every corpus statement through its fragment and its decoded tree as through a fresh parse', () => {
    const differences: string[] = [];
    for (const sql of noemataStatements()) {
      let fresh: { raw: string; reduced: string };
      try {
        const tree = parse(sql);
        fresh = {
          raw: print(tree),
          reduced: renderQueryNode(toQueryNode(tree, { build: q.cached }).node, undefined).sql,
        };
      } catch (error) {
        if (!SQLParseError.is(error)) {
          throw error;
        }
        continue;
      }
      const raw = q.uncached.syntax.statement(sql);
      const rendered = [0, 1].map(() => ({
        raw: clickhouseDialect.render(raw).sql,
        reduced: renderQueryNode(
          toQueryNode(textTree('statement', sql, q.cached) as ClickHouseQueryExpression, {
            build: q.cached,
          }).node,
          undefined,
        ).sql,
      }));
      if (rendered.some(({ raw, reduced }) => raw !== fresh.raw || reduced !== fresh.reduced)) {
        differences.push(sql);
      }
    }
    expect(differences).toEqual([]);
  });

  it('parses an interned text once for its render, its reading and its tree readers', () => {
    const statementSQL = 'SELECT syntax_tree_facts_shared FROM logs';
    const expressionSQL = 'syntax_tree_facts_shared + 1';
    const trees: Record<string, boolean> = {};
    expect(
      parsesOf(() => {
        // The uncached syntax keeps nothing, so this parse is its own.
        clickhouseDialect.parseOrThrow(q.uncached, statementSQL);
        clickhouseDialect.render(q.cached.syntax.statement(statementSQL));
        clickhouseDialect.readSyntax(q.cached.syntax.of('statement', statementSQL));
        trees.statement = sameTree(
          textTree('statement', statementSQL, q.cached),
          textTree('statement', statementSQL, q.cached),
        );
        clickhouseDialect.parseExpressionOrThrow(q.uncached, expressionSQL);
        expressionReferences(readSyntaxTree(q.cached.syntax.of('expression', expressionSQL)));
        clickhouseDialect.readSyntax(q.cached.syntax.of('expression', expressionSQL));
        trees.expression = sameTree(
          textExpressionTree(expressionSQL, q.cached),
          textExpressionTree(expressionSQL, q.cached),
        );
      }),
    ).toEqual([
      // One parse of the uncached syntax and one of the interned syntax, whose
      // later readers decode the fragment that the parse kept.
      { position: 'expression', parses: 2, repeats: 1 },
      { position: 'statement', parses: 2, repeats: 1 },
    ]);
    expect(trees).toEqual({ statement: true, expression: true });
  });

  it('keeps a fragment and no tree on a syntax: each tree reader decodes a tree of its own', () => {
    const syntax = q.cached.syntax.of('expression', 'syntax_trees_no_tree(a) + {n:Int64}');
    const leaf = q.cached.syntax.expression(syntax.text);
    const before = syntax.keptAST('clickhouse');
    let first: unknown;
    let second: unknown;
    expect(
      parsesOf(() => {
        first = expressionTree(leaf);
        second = expressionTree(leaf);
      }),
    ).toEqual([{ position: 'expression', parses: 1, repeats: 0 }]);
    const kept = syntax.keptAST('clickhouse');
    expect({
      before,
      kept: kept !== undefined,
      // The first reader read the parser's tree and the second decoded the fragment.
      distinct: first !== second,
      same: sameTree(first, second),
      decoded: sameTree(second, decodeAST(kept!, [kept!.region])),
    }).toEqual({ before: undefined, kept: true, distinct: true, same: true, decoded: true });
  });

  it('throws a new SQLParseError with the same fields on every read of a failing text', () => {
    const sql = 'SELECT FROM WHERE syntax_trees_cached_error';
    let thrown: SQLParseError[] = [];
    expect(
      parsesOf(() => {
        thrown = [0, 1].map(() => {
          try {
            textTree('statement', sql, q.cached);
          } catch (error) {
            if (SQLParseError.is(error)) {
              return error;
            }
            throw error;
          }
          throw new Error('Expected a syntax error');
        });
      }),
    ).toEqual([{ position: 'statement', parses: 1, repeats: 0 }]);
    const fields = thrown.map(({ message, source, offset }) => ({ message, source, offset }));
    expect(fields).toEqual([
      { message: 'expected a select expression at offset 7', source: sql, offset: 7 },
      fields[0],
    ]);
    expect(thrown[1]).not.toBe(thrown[0]);
  });

  it('keeps one fragment on the syntax that every leaf of its text reads', () => {
    const statementSQL = 'SELECT syntax_trees_leaf FROM logs';
    const expressionSQL = 'syntax_trees_leaf + 1';
    const relationSQL = 'syntax_trees_leaf FINAL';
    const trees: Record<string, boolean> = {};
    expect(
      parsesOf(() => {
        const valued = q.cached.syntax.statement({ sql: statementSQL, parameters: { a: 1 } });
        const read = readSyntaxTree(valued.body.syntax);
        trees.statement =
          'tree' in read && sameTree(read.tree, textTree('statement', statementSQL, q.cached));
        trees.expression = sameTree(
          expressionTree(q.cached.syntax.expression(expressionSQL)),
          textExpressionTree(expressionSQL, q.cached),
        );
        const relation = readSyntaxTree(q.cached.syntax.relation(relationSQL).body.syntax);
        trees.relation =
          'tree' in relation &&
          sameTree(relation.tree, textTree('relation', relationSQL, q.cached));
      }),
    ).toEqual([
      { position: 'expression', parses: 1, repeats: 0 },
      { position: 'relation', parses: 1, repeats: 0 },
      { position: 'statement', parses: 1, repeats: 0 },
    ]);
    expect(trees).toEqual({ statement: true, expression: true, relation: true });
  });

  it('parses an uncached leaf once and keeps its fragment on the syntax instance', () => {
    const sql = 'syntax_trees_uncached + 1';
    const leaf = q.uncached.syntax.expression(sql);
    const { syntax } = leaf.body;
    expect(
      parsesOf(() => {
        expect(sameTree(expressionTree(leaf), expressionTree(leaf))).toBe(true);
        expect(sameTree(expressionTree(leaf), textExpressionTree(sql, q.cached))).toBe(true);
      }),
    ).toEqual([{ position: 'expression', parses: 2, repeats: 1 }]);
    const instance = syntax.instanceAST('clickhouse');
    expect({
      kept: syntax.keptAST('clickhouse'),
      region: instance && { id: instance.region.id, detached: instance.region.detached },
      // One chunk holds the fragment and its strings, with no word to spare.
      chunk: instance && instance.region.chunkAt(instance.offset).room,
    }).toEqual({ kept: undefined, region: { id: 0, detached: true }, chunk: 0 });
  });

  it('parses a syntax that keeps no fragment in a table once for every reader', () => {
    const b = q.uncached;
    const from = (item: QueryNode, where?: QueryNode) =>
      b.select({
        items: [b.selectItem(item as never)],
        from: b.ident('t'),
        where: where as never,
      });
    const threeTimes = (read: () => unknown) =>
      parsesOf(() => {
        for (let call = 0; call < 3; call++) {
          read();
        }
      }).reduce((sum, row) => sum + row.parses, 0);
    const render = b.syntax.expression('syntax_trees_render + 1');
    const operand = b.syntax.expression('syntax_trees_operand > 1');
    const twice = b.syntax.expression('syntax_trees_twice + 1');
    const spelled = b.syntax.expression('syntax_trees_spelled  ->  syntax_trees_spelled + 1');
    const columns = b.syntax.expression("COLUMNS('^syntax_trees_al')");
    const store = q.table();
    const held = store.cached.syntax.expression('syntax_trees_held + 1');
    clickhouseDialect.render(from(held));
    store.release(store.mark());
    const parses = {
      render: threeTimes(() => clickhouseDialect.render(from(render))),
      operand: threeTimes(() =>
        clickhouseDialect.render(from(b.ident('a'), b.and([operand, b.ident('b')]))),
      ),
      twice: threeTimes(() =>
        clickhouseDialect.render(from(twice, b.binary(twice, { equal: {} }, b.number(1)))),
      ),
      spelling: threeTimes(() => CLICKHOUSE_CANONICAL_RULES.spelling(spelled)),
      columns: threeTimes(() => columnSelection(columns, ['alpha', 'beta'])),
      held: threeTimes(() => clickhouseDialect.render(from(held))),
    };
    expect(parses).toEqual({ render: 1, operand: 1, twice: 1, spelling: 1, columns: 1, held: 1 });
    expect(held.body.syntax.instanceAST('clickhouse')?.region.detached).toBe(true);
    store[Symbol.dispose]();
  });

  it('does not parse a text again once its reading failed', () => {
    const syntax = q.cached.syntax.of('expression', 'syntax_trees_unreadable +');
    expect(
      parsesOf(() => {
        const reading = clickhouseDialect.readSyntax(syntax);
        expect({ reading, tree: readSyntaxTree(syntax) }).toEqual({
          reading: { unreadable: { reason: expect.any(String), offset: 25, source: syntax.text } },
          tree: { failure: { reason: expect.any(String), offset: 25, source: syntax.text } },
        });
      }),
    ).toEqual([{ position: 'expression', parses: 1, repeats: 0 }]);
  });

  it('parses each position with its own grammar', () => {
    const parsed = (
      [
        ['expression', 'a + 1'],
        ['relation', 'db.t FINAL'],
        ['relation', 'db.t AS x'],
        ['from_clause', 'db.t AS x JOIN u USING (k)'],
        ['statement', 'SELECT 1'],
        ['select_item', 'a AS b'],
        ['sort_item', 'a DESC'],
        ['grouping_element', 'ROLLUP(a, b)'],
        ['name', 'db.t'],
        ['name', 'a + 1'],
        ['sort_item', 'SELECT 1'],
      ] as const
    ).map(([position, sql]) => ({
      position,
      sql,
      parses: 'tree' in parseSyntaxTree(position, sql),
    }));
    expect(parsed).toEqual([
      { position: 'expression', sql: 'a + 1', parses: true },
      { position: 'relation', sql: 'db.t FINAL', parses: true },
      { position: 'relation', sql: 'db.t AS x', parses: false },
      { position: 'from_clause', sql: 'db.t AS x JOIN u USING (k)', parses: true },
      { position: 'statement', sql: 'SELECT 1', parses: true },
      { position: 'select_item', sql: 'a AS b', parses: true },
      { position: 'sort_item', sql: 'a DESC', parses: true },
      { position: 'grouping_element', sql: 'ROLLUP(a, b)', parses: true },
      { position: 'name', sql: 'db.t', parses: true },
      { position: 'name', sql: 'a + 1', parses: false },
      { position: 'sort_item', sql: 'SELECT 1', parses: false },
    ]);
  });
});
