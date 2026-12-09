import type { ASTFragment } from './ast/ast_fragment.ts';
import type { ASTRegion } from './ast/ast_region.ts';
import type { StatementAST } from './ast/statement_ast.ts';
import type { SQLPlaceholder } from './placeholders.ts';
import type { QueryInterningTable } from './query_interning_table.ts';
import type { QueryRenderContext } from './query_node.ts';

/** What a dialect composes the statement AST of a query node with. */
export interface StatementASTOptions {
  /**
   * The region that takes the fragment of the statement itself. The caller
   * owns it and keeps it for as long as it reads the statement.
   */
  region: ASTRegion;
  /** Whether a nested level that carries its own context is a mark record, so that a printer reports its offset. */
  levels: boolean;
  /**
   * The values that the caller holds for placeholders without a value in
   * the tree, by name. `QueryRenderer.ast` gives each of these names a hole
   * with its value; `QueryRenderer.render` keeps them beside the statement
   * (`QueryRenderOptions.parameters`).
   */
  parameters: Readonly<Record<string, unknown>> | undefined;
  /**
   * The interning table whose chain stores the interned nodes of the tree:
   * the table of a frame store, or the process table (`q.process`) for a
   * tree of module constants and uncached nodes.
   */
  interning: QueryInterningTable;
}

/**
 * Where the value of one position of a statement's parameter list comes
 * from:
 * - `constant`: the tree holds it, as a parameter node, a value of a text
 *   leaf or a literal slot value. `type` is `null` for a value that no
 *   record declares a type for (`AST_PARAMETER_FIELDS.type`).
 * - `lookup`: a placeholder `name` that no part of the tree binds, which
 *   reads its value from the context of the statement. The position holds
 *   the value of `StatementASTOptions.parameters` for the name, and
 *   `undefined` when those values do not hold it and the caller resolves it.
 * - `text`: a value of text that the lexer cannot read, which the text
 *   reads under `name` and a database request binds by that name.
 *
 * `type` is the declared type text of the dialect.
 */
export type StatementHole =
  | { readonly constant: { readonly type: string | null } }
  | { readonly lookup: { readonly name: string; readonly type: string } }
  | { readonly text: { readonly name: string } };

/** A nested level of a composed statement that carries its own context, by the index of its mark record. */
export interface ComposedLevel {
  context: QueryRenderContext;
}

/**
 * The statement AST of a query node. The statement references the kept
 * fragments of the interned nodes and syntaxes below the node, so it counts
 * as an open statement of each interning table that holds one of them until
 * it is disposed. A release of such a table frees the chunk of a dropped
 * fragment only after the statement is disposed.
 */
export interface ComposedStatement extends Disposable {
  readonly statement: StatementAST;
  /** Whether the root composed as a statement: a select, a set operation, or text in the statement position. */
  readonly statementShaped: boolean;
  /** The nested levels that carry their own context, by mark index; empty without `StatementASTOptions.levels`. */
  readonly levels: readonly ComposedLevel[];
  /**
   * The names that read their value beside the statement: those of
   * `StatementASTOptions.parameters`, and each `qpN` name of a placeholder
   * without a value in the tree. No position of the statement has one of
   * these names.
   */
  readonly outside: Readonly<Record<string, unknown>> | undefined;
  /**
   * Where the value of each position of `statement.parameters` comes from,
   * by position. A statement that `QueryRenderer.ast` composed has a hole
   * for each placeholder that the tree leaves free, and no name beside it
   * but those of `text` holes.
   */
  readonly holes: readonly StatementHole[];
  /**
   * The tables that the statement reads, without the names of the CTEs in
   * scope, which the composition recorded: equal to `referencedTables` of
   * the composed node.
   */
  readonly tables: ReadonlySet<string>;
  /**
   * Fragments written during `QueryRenderer.ast`, in write order. A kept
   * region drops them individually, and `QueryInterningTable.keepStatement`
   * copies the fragments reachable from the root. Other compositions have an
   * empty list; their region owner frees storage by chunk.
   */
  readonly written: readonly ASTFragment[];
  /**
   * Counts the statement as open again on each interning table whose kept
   * region it references, until the result is disposed. An execution of a
   * statement that its owner keeps after it disposed the composition holds
   * it, so a release of those tables frees no chunk that the execution reads.
   */
  reopen(): Disposable;
}

/** The SQL text of a composed statement, which a database request sends with the values of its positions. */
export interface StatementText {
  readonly sql: string;
  /** The placeholders of `sql` that the print recorded; `undefined` when it recorded none (see `RenderedQuery.placeholders`). */
  readonly placeholders: readonly SQLPlaceholder[] | undefined;
  /**
   * The position in `StatementAST.parameters` of the value of each name that
   * `sql` binds a value by: the placeholder of a position, and the name of a
   * `text` hole.
   */
  readonly positions: Readonly<Record<string, number>>;
}
