import type { LevelScoping } from './level_frames.ts';
import type { AnalysisContext } from './analysis_context.ts';
import type { SQLPlaceholder } from './placeholders.ts';
import type {
  QueryBuilder,
  QueryExpressionNode,
  QueryNode,
  QuerySyntaxNode,
  RenderedLevel,
} from './query_node.ts';
import type { QuerySyntax, QuerySyntaxReading } from './query_syntax.ts';
import type { SQLDialect } from './sql_dialect.ts';

/** Facts a dialect reads from the text of a syntax leaf. */
export interface OpaqueTextFacts {
  /** Names found outside string literals, including dotted paths. */
  names: ReadonlySet<string>;
  /**
   * The unqualified names the text reads from its scope, excluding names it
   * binds itself, such as lambda parameters. `undefined` when the scope cannot
   * be read in full: the text is not an expression or does not parse, or
   * holds a qualified path, a subquery, an alias, a `*`, a column matcher, a
   * call with a relation argument, an identifier placeholder, or a named window.
   */
  free: ReadonlySet<string> | undefined;
  /** Whether the text selects columns by name: a `*` projection or a column-matching call (`QueryCatalogs.isColumnMatcher`). */
  selectsDynamicColumns: boolean;
  /** Whether the text calls an aggregate function. */
  callsAggregate: boolean;
  /**
   * Table names the text reads in its position, or `undefined` when the text
   * does not parse.
   */
  tables: ReadonlySet<string> | undefined;
}

/** Reads a dialect's SQL text into query nodes. */
export interface QueryParser {
  /** The dialect's name, under which a text leaf keeps its parse. */
  readonly name: SQLDialect;

  /** The context in which nodes parse and analyse under this dialect. */
  readonly context: AnalysisContext;

  /**
   * The rules for the names a level binds, which a context with this parser
   * answers lookups by (see `NodeContext.lookup`).
   */
  readonly scoping: LevelScoping;

  /**
   * Parses a SQL statement into query nodes and throws `QueryParseError` if
   * SQL parsing fails. `build` supplies the syntax of the text: the cached
   * builders of a table store the text and its reading in that table, and
   * uncached builders read a syntax that the chain of their table holds and
   * otherwise parse the text on each call and keep nothing. A caller that
   * parses text of no owner, such as a statement typed in a console or text
   * read from the database, passes `q.uncached`.
   */
  parseOrThrow(build: QueryBuilder, sql: string, parameters?: Record<string, unknown>): QueryNode;

  /**
   * Parses a SQL statement into query nodes. Returns text that fails SQL
   * parsing in a statement leaf. Clauses such as trailing `FORMAT` still throw.
   * `levels` gives each nested query level that starts at an offset of `sql`
   * its own context, as `render` returned them. `build` is as in
   * {@link parseOrThrow}.
   */
  parseOrRaw(
    build: QueryBuilder,
    sql: string,
    parameters?: Record<string, unknown>,
    levels?: readonly RenderedLevel[],
  ): QueryNode;

  /**
   * Parses a SQL expression into an expression node and throws
   * `QueryParseError` if SQL parsing fails. Binds `parameters` and reads
   * `build` as in {@link parseOrThrow}.
   */
  parseExpressionOrThrow(
    build: QueryBuilder,
    sql: string,
    parameters?: Record<string, unknown>,
  ): QueryExpressionNode;

  /**
   * Parses a SQL expression into an expression node. Returns text that fails
   * SQL parsing in an expression leaf. `build` is as in {@link parseOrThrow}.
   */
  parseExpressionOrRaw(
    build: QueryBuilder,
    sql: string,
    parameters?: Record<string, unknown>,
  ): QueryExpressionNode;

  /**
   * The reading of `syntax` with the grammar of its position: the node it
   * reduces to without bound values, or the parse error. Each syntax keeps
   * its reading, so a text is read once per dialect.
   */
  readSyntax(syntax: QuerySyntax): QuerySyntaxReading;

  /**
   * The node `node`'s text reads to with its placeholder values bound, or
   * `node` itself when the text does not parse or the dialect cannot reduce
   * it further: never a new text leaf of the same text.
   */
  parseSyntax(node: QuerySyntaxNode): QueryNode;

  /**
   * The {@link OpaqueTextFacts} of a leaf's text, or `undefined` when the text
   * cannot be tokenized or names a placeholder whose identifier is not bound —
   * a caller then keeps everything rather than prune against it.
   */
  textFacts(node: QuerySyntaxNode): OpaqueTextFacts | undefined;

  /**
   * Every parameter placeholder in `sql`, in source order, found by the
   * dialect's lexer so a brace inside a string literal or a comment is never
   * one. Empty when the dialect cannot read the text.
   */
  scanPlaceholders(sql: string): readonly SQLPlaceholder[];

  /**
   * The placeholders of `syntax`'s text, as {@link scanPlaceholders} finds
   * them. The syntax keeps them, so a text is scanned once per dialect.
   */
  syntaxPlaceholders(syntax: QuerySyntax): readonly SQLPlaceholder[];
}
