import type { ASTFragment } from './ast/ast_fragment.ts';
import type { ASTRegion } from './ast/ast_region.ts';
import type { StatementAST } from './ast/statement_ast.ts';
import type {
  ComposedLevel,
  ComposedStatement,
  StatementHole,
  StatementText,
} from './composed_statement.ts';
import type { QueryInterningTable } from './query_interning_table.ts';
import type { QueryNode } from './query_node.ts';
import type { QueryRenderer } from './query_renderer.ts';

/** The {@link KeptStatement.positions} of a statement without a `lookup` hole. */
const NO_POSITIONS: Readonly<Record<string, number>> = Object.freeze({});

/**
 * A statement AST shared by prepared statements with the same key in one
 * interning table. The key includes the root hash and each `text` hole's
 * position and name. The statement holds what follows from its AST: its
 * holes, the tables it reads, the position of each `lookup` hole, its
 * statement key and its SQL text. Parameter values remain specific to each
 * user.
 *
 * The copied root references fragments in {@link source}, the compiled tree
 * used to create the copies. Each user's mark marks that tree while the user
 * holds the statement.
 *
 * {@link value} is one value of the statement's keeper, of type `V`, which
 * this package never reads.
 */
export class KeptStatement<V = unknown> {
  /** The root hash and the position and name of each `text` hole. */
  readonly key: string;
  /**
   * The structural hash of the root (`ASTFragment.hash`), read once: the
   * identity of the statement without its values.
   */
  readonly statementKey: string;
  /** The interning table whose kept region holds the statement. */
  readonly table: QueryInterningTable;
  /** The copy of the root fragment in the table's kept region. */
  readonly root: ASTFragment;
  /** The referenced regions, with the table's kept region first and each region listed once. */
  readonly regions: readonly ASTRegion[];
  /** The statement's copied fragments in the kept region, with the root last. */
  readonly fragments: readonly ASTFragment[];
  /** The compiled tree that the copies were composed from; see the class description. */
  readonly source: QueryNode;
  /** The position of the `lookup` hole of each name of the statement. */
  readonly positions: Readonly<Record<string, number>>;
  /** The disposed composition whose facts are shared by users. */
  readonly #composition: ComposedStatement;
  /** Number of prepared statements that still hold this statement. */
  users = 0;
  /** The value that the statement's keeper sets; `undefined` until it sets one. */
  value: V | undefined = undefined;
  /** The SQL text, printed on the first read ({@link text}). */
  #text: StatementText | undefined = undefined;

  constructor(
    key: string,
    statementKey: string,
    table: QueryInterningTable,
    root: ASTFragment,
    fragments: readonly ASTFragment[],
    regions: readonly ASTRegion[],
    composition: ComposedStatement,
    source: QueryNode,
  ) {
    this.key = key;
    this.statementKey = statementKey;
    this.table = table;
    this.root = root;
    this.fragments = fragments;
    this.regions = regions;
    this.#composition = composition;
    this.source = source;
    this.positions = lookupPositions(composition.holes);
  }

  /** Where the value of each position of the statement comes from (`ComposedStatement.holes`). */
  get holes(): readonly StatementHole[] {
    return this.#composition.holes;
  }

  /** The tables that the statement reads (`ComposedStatement.tables`). */
  get tables(): ReadonlySet<string> {
    return this.#composition.tables;
  }

  /**
   * Counts the statement as open again on each interning table whose kept
   * fragments it references, until the result is disposed
   * (`ComposedStatement.reopen`).
   */
  reopen(): Disposable {
    return this.#composition.reopen();
  }

  /**
   * The value of each `text` hole at a position from `from` on, by name,
   * from the composition copied into this statement. When `from` is the
   * number of holes produced by composing the source tree without
   * parameters, the returned values are compile parameters embedded in text
   * that the lexer cannot read. Passing those values to a composition of
   * {@link source} reproduces the statement's holes.
   */
  textParameters(from: number): Record<string, unknown> {
    const { holes } = this.#composition;
    const values = this.#composition.statement.parameters;
    const parameters: Record<string, unknown> = {};
    for (let position = from; position < holes.length; position++) {
      const hole = holes[position]!;
      if ('text' in hole) {
        parameters[hole.text.name] = values[position];
      }
    }
    return parameters;
  }

  /** Whether the table holds the statement's fragments: a user holds the statement and the table was not disposed. */
  get held(): boolean {
    return this.users > 0 && !this.table.disposed;
  }

  /** Whether {@link text} printed the SQL text. */
  get printed(): boolean {
    return this.#text !== undefined;
  }

  /**
   * The SQL text of the statement, printed by `renderer` on the first read
   * and held afterwards. The text holds a placeholder for each position
   * (`QueryRenderer.print`), so it is the same for every user, and a reader
   * binds a user's values when it reads it. The renderer is the one of the
   * dialect that composed the statement; the first read happens while the
   * table holds the fragments.
   */
  text(renderer: Pick<QueryRenderer, 'print'>): StatementText {
    return (this.#text ??= renderer.print(this.composed(this.#composition.statement.parameters)));
  }

  /**
   * Returns this statement with the parameter values `parameters`, for a
   * reader of one composition such as a printer. The result shares the
   * fragments and composition facts; its disposal has no effect.
   */
  composed(parameters: StatementAST['parameters']): ComposedStatement {
    return new KeptComposition(this, this.#composition, parameters);
  }
}

/** The position of the `lookup` hole of each name in `holes`. */
function lookupPositions(holes: readonly StatementHole[]): Readonly<Record<string, number>> {
  let positions: Record<string, number> | undefined;
  for (let position = 0; position < holes.length; position++) {
    const hole = holes[position]!;
    if ('lookup' in hole) {
      positions ??= {};
      positions[hole.lookup.name] = position;
    }
  }
  return positions ?? NO_POSITIONS;
}

/** A {@link KeptStatement} with the values of one reader's positions; see {@link KeptStatement.composed}. */
class KeptComposition implements ComposedStatement {
  readonly statement: StatementAST;
  readonly #kept: KeptStatement;
  readonly #composition: ComposedStatement;

  constructor(
    kept: KeptStatement,
    composition: ComposedStatement,
    parameters: StatementAST['parameters'],
  ) {
    this.statement = { root: kept.root, regions: kept.regions, parameters };
    this.#kept = kept;
    this.#composition = composition;
  }

  get statementShaped(): boolean {
    return this.#composition.statementShaped;
  }

  get levels(): readonly ComposedLevel[] {
    return this.#composition.levels;
  }

  get outside(): Readonly<Record<string, unknown>> | undefined {
    return this.#composition.outside;
  }

  get holes(): readonly StatementHole[] {
    return this.#composition.holes;
  }

  get tables(): ReadonlySet<string> {
    return this.#composition.tables;
  }

  get written(): readonly ASTFragment[] {
    return this.#kept.fragments;
  }

  reopen(): Disposable {
    return this.#composition.reopen();
  }

  [Symbol.dispose](): void {}
}
