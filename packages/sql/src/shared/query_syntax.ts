import type { InternedHolder, InternedMark } from './interned_mark.ts';
import type { ASTFragment } from './ast/ast_fragment.ts';
import {
  droppedFragment,
  keptFragment,
  RELEASED_AST,
  type KeptAST,
  type KeptASTField,
} from './ast/kept_ast.ts';
import type { SQLPlaceholder } from './placeholders.ts';
import type { QueryInterningTable } from './query_interning_table.ts';
import type { QueryNode } from './query_node.ts';
import type { OpaqueTextFacts, QueryParser } from './query_parser.ts';
import type { SQLDialect } from './sql_dialect.ts';

/**
 * The grammar position SQL text is written for. A dialect reads the text
 * with the grammar of that position only. `relation` text is one table
 * reference without an alias or a join. `from_clause` text is what may
 * follow `FROM`, with aliases and joins; a dialect's reduction keeps a
 * relation it has no node form for, such as an `ARRAY JOIN`, in it.
 */
export type QuerySyntaxPosition =
  | 'expression'
  | 'relation'
  | 'from_clause'
  | 'statement'
  | 'select_item'
  | 'sort_item'
  | 'grouping_element'
  | 'name';

/**
 * The fields of a failed parse. A syntax keeps these fields instead of an
 * error, whose stack trace retains the objects of the compilation that first
 * read the text.
 */
export interface QuerySyntaxFailure {
  /** The message without the offset. */
  readonly reason: string;
  /** The offset in the text where parsing stopped. */
  readonly offset: number;
}

/**
 * A dialect's reading of a {@link QuerySyntax}: the node the text reduces to
 * without bound values, or the failure of its parse. A failed text is never
 * parsed again under the same dialect.
 */
export type QuerySyntaxReading = { node: QueryNode } | { unreadable: QuerySyntaxFailure };

/** What a dialect keeps on a syntax for one dialect name. */
interface DialectState {
  readonly dialect: SQLDialect;
  reading?: QuerySyntaxReading;
  /** `false` when the text has no facts. */
  facts?: OpaqueTextFacts | false;
  placeholders?: readonly SQLPlaceholder[];
}

/**
 * SQL text for one grammar position, with what each dialect computes once:
 * the reading, the facts, the placeholders, and the AST fragment of the
 * parse ({@link QuerySyntax.keptAST}, {@link QuerySyntax.instanceAST}). A
 * syntax keeps no syntax tree: a reader of a tree decodes the fragment or
 * parses the text. A syntax is not
 * a query node: a {@link QuerySyntaxNode} places
 * it in a tree, with the values of its placeholders. An interned syntax comes
 * from the cached syntax builders of an interning table, which holds one
 * syntax per position and text; its readings are built with the cached
 * builders of that table.
 */
export class QuerySyntax<
  out P extends QuerySyntaxPosition = QuerySyntaxPosition,
> implements InternedHolder {
  readonly position: P;
  readonly text: string;
  /** A private field, so that a comparison of two syntaxes does not compare their tables. */
  readonly #table: QueryInterningTable | null;
  #state: DialectState | undefined;
  /** The leaf without bound values that the cached syntax builders return for this syntax. */
  #leaf: QueryNode | undefined;
  /** The epoch of the latest `InternedMark` that visited the syntax; 0 before the first. */
  #marked = 0;
  /**
   * The AST fragment of the parse of the text that a dialect keeps on the
   * syntax. Owner: the interning table that stores the syntax, whose kept
   * region holds the fragment. Key: the syntax, for one dialect at a time.
   * Release: `QueryInterningTable.release` drops it with the syntax
   * ({@link dropAST}). The fragment references no other fragment, so a mark
   * passes no value for it.
   */
  #ast: KeptASTField;
  /**
   * A cache of the AST fragment of the parse of the text for a syntax that
   * keeps none in a table ({@link keepsAST} is `false`): the fragment is in
   * a detached region of its own (`ASTRegion.detached`) and registers with
   * no table. Owner: the syntax instance, with which the fragment is
   * collected. It has no key and no bound beyond the instance, and holds
   * one dialect's fragment at a time. It references no other fragment and
   * no node, so a mark passes no value for it.
   */
  #instanceAST: KeptAST | undefined;

  constructor(position: P, text: string, table: QueryInterningTable | null) {
    this.position = position;
    this.text = text;
    this.#table = table;
  }

  /**
   * The interning table that stores this syntax, whose cached builders build
   * its readings; `null` for a syntax that no table stores.
   */
  get table(): QueryInterningTable | null {
    return this.#table;
  }

  /** Whether an interning table holds this syntax, so its reading is built from interned nodes. */
  get interned(): boolean {
    return this.#table !== null;
  }

  /**
   * Stamps the syntax with the epoch of `mark` and passes its leaf and its
   * reading to the mark. The kept fragment holds no query node. Returns
   * at once for a syntax that the mark stamped, and for a syntax of a table
   * above the marked table.
   */
  markInterned(mark: InternedMark): void {
    if (this.#marked === mark.epoch) {
      return;
    }
    const table = this.#table;
    if (table !== null && table.level < mark.level) {
      return;
    }
    this.#marked = mark.epoch;
    if (this.#leaf !== undefined) {
      mark.node(this.#leaf);
    }
    const reading = this.#state?.reading;
    if (reading !== undefined && 'node' in reading) {
      mark.node(reading.node);
    }
  }

  /** Whether `mark` visited the syntax. */
  markedIn(mark: InternedMark): boolean {
    return this.#marked === mark.epoch;
  }

  /**
   * Whether a dialect may keep the AST fragment of the text's parse on the
   * syntax: an interning table stores the syntax, and no release of that
   * table dropped it.
   */
  get keepsAST(): boolean {
    return this.#table !== null && this.#ast !== RELEASED_AST;
  }

  /**
   * The AST fragment that `dialect` keeps on the syntax, or `undefined` when
   * the syntax keeps none.
   * @throws KeptByOtherDialectError when the syntax keeps a fragment of another dialect.
   */
  keptAST(dialect: SQLDialect): ASTFragment | undefined {
    return keptFragment(this.#ast, dialect);
  }

  /**
   * Keeps `fragment`, the AST fragment of the text's parse in `dialect`,
   * written into the kept region of {@link table}. The caller checked
   * {@link keepsAST}.
   * @throws KeptByOtherDialectError when the syntax keeps a fragment of another dialect.
   */
  keepAST(dialect: SQLDialect, fragment: ASTFragment): void {
    keptFragment(this.#ast, dialect);
    this.#ast = { dialect, fragment };
  }

  /**
   * Clears the kept AST fragment and returns it. The syntax keeps no
   * fragment afterwards: a release dropped it from its table, so no later
   * release would drop a fragment it kept.
   */
  dropAST(): ASTFragment | undefined {
    const fragment = droppedFragment(this.#ast);
    this.#ast = RELEASED_AST;
    return fragment;
  }

  /**
   * The AST fragment that `dialect` keeps on the syntax instance
   * ({@link keepInstanceAST}), or `undefined` when it keeps none.
   * @throws KeptByOtherDialectError when the instance keeps a fragment of another dialect.
   */
  instanceAST(dialect: SQLDialect): ASTFragment | undefined {
    return keptFragment(this.#instanceAST, dialect);
  }

  /**
   * Keeps `fragment`, the AST fragment of the text's parse in `dialect`,
   * written into a detached region, on the syntax instance. The caller
   * found that the syntax does not {@link keepsAST}.
   * @throws KeptByOtherDialectError when the instance keeps a fragment of another dialect.
   */
  keepInstanceAST(dialect: SQLDialect, fragment: ASTFragment): void {
    keptFragment(this.#instanceAST, dialect);
    this.#instanceAST = { dialect, fragment };
  }

  /** The reading under `dialect`, computed by `read` on the first call for that dialect. */
  reading(
    dialect: SQLDialect,
    read: (syntax: QuerySyntax<P>) => QuerySyntaxReading,
  ): QuerySyntaxReading {
    const state = QuerySyntax.#stateFor(this, dialect);
    return (state.reading ??= read(this));
  }

  /** The reading under `dialect` when one was computed, without computing one. */
  knownReading(dialect: SQLDialect): QuerySyntaxReading | undefined {
    const state = this.#state;
    return state?.dialect === dialect ? state.reading : undefined;
  }

  /** The facts under `dialect`, computed by `read` on the first call for that dialect. */
  facts(
    dialect: SQLDialect,
    read: (syntax: QuerySyntax<P>) => OpaqueTextFacts | undefined,
  ): OpaqueTextFacts | undefined {
    const state = QuerySyntax.#stateFor(this, dialect);
    state.facts ??= read(this) ?? false;
    return state.facts === false ? undefined : state.facts;
  }

  /** The placeholders of the text under `dialect`, scanned by `parser` on the first call for that dialect. */
  placeholders(
    dialect: SQLDialect,
    parser: Pick<QueryParser, 'scanPlaceholders'>,
  ): readonly SQLPlaceholder[] {
    const state = QuerySyntax.#stateFor(this, dialect);
    return (state.placeholders ??= parser.scanPlaceholders(this.text));
  }

  /** The leaf `create` builds for this syntax, kept for the next call. */
  leaf<N extends QueryNode>(create: (syntax: QuerySyntax<P>) => N): N {
    return (this.#leaf ??= create(this)) as N;
  }

  /** The state of `syntax` under `dialect`, replacing the state of another dialect. */
  static #stateFor(syntax: QuerySyntax, dialect: SQLDialect): DialectState {
    const state = syntax.#state;
    if (state?.dialect === dialect) {
      return state;
    }
    return (syntax.#state = { dialect });
  }
}
