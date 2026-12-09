import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import { nodeAccounting } from '@noemata/sql/node_accounting.ts';
import type { QueryBuilder, QuerySyntaxNode } from '@noemata/sql/query_node.ts';
import type { QuerySyntax, QuerySyntaxPosition } from '@noemata/sql/query_syntax.ts';
import type {
  ClickHouseExpression,
  ClickHouseGroupingElement,
  ClickHouseIdentifier,
  ClickHouseQueryExpression,
  ClickHouseRelation,
  ClickHouseSort,
} from './ast.ts';
import { decodeAST, encodeASTRoot, type ASTRootName } from './ast_encode.ts';
import { SQLParseError, type SQLParseFailure, type SyntaxTree } from './parse_error.ts';
import {
  parseExpressionSyntax,
  parseFromClauseSyntax,
  parseGroupingElementSyntax,
  parseNameSyntax,
  parseRelationSyntax,
  parseSortItemSyntax,
  parseStatementSyntax,
} from './parser.ts';

/** The ClickHouse tree the grammar of each syntax position reads. */
export interface ClickHousePositionTrees {
  expression: ClickHouseExpression;
  /** One table reference without an alias or a join. */
  relation: ClickHouseRelation;
  from_clause: ClickHouseRelation;
  statement: ClickHouseQueryExpression;
  /** An expression with an optional alias. */
  select_item: ClickHouseExpression;
  sort_item: ClickHouseSort;
  grouping_element: ClickHouseGroupingElement;
  name: ClickHouseIdentifier;
}

/** The grammar of each position. */
const PARSERS: {
  readonly [P in QuerySyntaxPosition]: (sql: string) => SyntaxTree<ClickHousePositionTrees[P]>;
} = {
  expression: (sql) => parseExpressionSyntax(sql),
  relation: (sql) => parseRelationSyntax(sql),
  from_clause: (sql) => parseFromClauseSyntax(sql),
  statement: (sql) => parseStatementSyntax(sql),
  select_item: (sql) => parseExpressionSyntax(sql),
  sort_item: (sql) => parseSortItemSyntax(sql),
  grouping_element: (sql) => parseGroupingElementSyntax(sql),
  name: (sql) => parseNameSyntax(sql),
};

/** Parses `sql` with the grammar of `position`, returning the fields of a syntax error. */
export function parseSyntaxTree<P extends QuerySyntaxPosition>(
  position: P,
  sql: string,
): SyntaxTree<ClickHousePositionTrees[P]> {
  return PARSERS[position](sql);
}

/** The dialect name under which a syntax keeps its ClickHouse fragment and reading. */
const DIALECT = 'clickhouse';

/** The kind of root that the fragment of a text in each position holds. */
const ROOTS: { readonly [P in QuerySyntaxPosition]: ASTRootName } = {
  expression: 'node',
  relation: 'node',
  from_clause: 'node',
  statement: 'node',
  select_item: 'node',
  sort_item: 'sort',
  grouping_element: 'grouping_element',
  name: 'name',
};

/**
 * The failure of the parse of `syntax`'s text when a read found one before.
 * The syntax keeps it as its reading, so a text that failed is not parsed
 * again.
 */
function knownSyntaxFailure(syntax: QuerySyntax): SQLParseFailure | undefined {
  const known = syntax.knownReading(DIALECT);
  return known !== undefined && 'unreadable' in known
    ? (known.unreadable as SQLParseFailure)
    : undefined;
}

/**
 * The fragment that `syntax` holds of the parse of its text, or `undefined`
 * when no parse has kept one yet: the fragment in the kept region of the
 * interning table that stores the syntax, or, for a syntax that keeps none
 * there ({@link keepsSyntaxFragment}), the fragment on the syntax instance
 * (`QuerySyntax.instanceAST`). The caller found no {@link knownSyntaxFailure}:
 * a text that failed to parse can keep a `raw` record of its text in the
 * table.
 */
export function keptSyntaxFragment(syntax: QuerySyntax): ASTFragment | undefined {
  return keepsSyntaxFragment(syntax) ? syntax.keptAST(DIALECT) : syntax.instanceAST(DIALECT);
}

/**
 * Whether the one parse of `syntax` keeps its fragment in the kept region of
 * a table: an interning table stores the syntax, no release dropped it, and
 * the table is not disposed.
 */
export function keepsSyntaxFragment(syntax: QuerySyntax): boolean {
  const { table } = syntax;
  return table !== null && syntax.keepsAST && !table.disposed;
}

/**
 * Parses the text of `syntax` with the grammar of its position. This is the
 * one parse of the syntax: the tree is encoded as a fragment and kept
 * ({@link keptSyntaxFragment}), in the kept region of the interning table
 * that stores the syntax, or else in a detached region on the syntax
 * instance. The caller reads the returned tree and drops it. A failure is
 * kept as the reading of the syntax ({@link knownSyntaxFailure}).
 *
 * The caller found no kept fragment and no known failure.
 */
function parseSyntax<P extends QuerySyntaxPosition>(
  syntax: QuerySyntax<P>,
): SyntaxTree<ClickHousePositionTrees[P]> {
  const parsed = parseSyntaxTree(syntax.position, syntax.text);
  if ('failure' in parsed) {
    const { failure } = parsed;
    syntax.reading(DIALECT, () => ({ unreadable: failure }));
    return parsed;
  }
  const root = ROOTS[syntax.position];
  const tree = parsed.tree as object;
  if (keepsSyntaxFragment(syntax)) {
    syntax.keepAST(DIALECT, encodeASTRoot(syntax.table!.astWriter, root, tree));
  } else {
    syntax.keepInstanceAST(DIALECT, encodeASTRoot(new ASTWriter(ASTRegion.detached()), root, tree));
  }
  return parsed;
}

/**
 * The fragment of the parse of `syntax`'s text, or `undefined` when the text
 * does not parse. The fragment is the one that the syntax keeps
 * ({@link keptSyntaxFragment}), written at the one parse of the text
 * ({@link parseSyntax}), and nothing is decoded.
 */
export function readSyntaxFragment(syntax: QuerySyntax): ASTFragment | undefined {
  if (knownSyntaxFailure(syntax) !== undefined) {
    return undefined;
  }
  const kept = keptSyntaxFragment(syntax);
  if (kept !== undefined) {
    return kept;
  }
  return 'failure' in parseSyntax(syntax) ? undefined : keptSyntaxFragment(syntax);
}

/**
 * The tree of `syntax`'s text in its position, or the failure of its parse.
 * A syntax keeps no tree: the tree is decoded from the fragment that the
 * syntax keeps, at each call, and is parsed when the syntax keeps none yet
 * ({@link parseSyntax}). A decoded tree holds no spans. Each call returns
 * its own tree.
 */
export function readSyntaxTree<P extends QuerySyntaxPosition>(
  syntax: QuerySyntax<P>,
): SyntaxTree<ClickHousePositionTrees[P]> {
  const failure = knownSyntaxFailure(syntax);
  if (failure !== undefined) {
    return { failure };
  }
  const kept = keptSyntaxFragment(syntax);
  if (kept !== undefined) {
    nodeAccounting?.recordDecode(syntax.position);
    return { tree: decodeAST(kept, [kept.region]) as ClickHousePositionTrees[P] };
  }
  return parseSyntax(syntax);
}

/** Returns the tree in `entry` or throws a new {@link SQLParseError} from its failure. */
function treeOf<Tree>(entry: SyntaxTree<Tree>): Tree {
  if ('failure' in entry) {
    throw SQLParseError.from(entry.failure);
  }
  return entry.tree;
}

/** Returns an expression leaf's tree, read at each call ({@link readSyntaxTree}). */
export function expressionTree(node: QuerySyntaxNode<'expression'>): ClickHouseExpression {
  return treeOf(readSyntaxTree(node.body.syntax));
}

/**
 * Returns the expression tree for `sql`, read through the syntax that `build`
 * returns for the text ({@link readSyntaxTree}): the syntax of the cached
 * builders of a table keeps the fragment that the tree is decoded from.
 */
export function textExpressionTree(sql: string, build: QueryBuilder): ClickHouseExpression {
  return treeOf(readSyntaxTree(build.syntax.of('expression', sql)));
}
