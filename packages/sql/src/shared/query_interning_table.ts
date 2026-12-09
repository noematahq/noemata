import { observeQueryCache, recordQueryCacheLookup, type QueryCacheName } from '@noemata/telemetry';
import type { ASTFragment } from './ast/ast_fragment.ts';
import type { KeptASTStatement, KeptASTTemplate, KeptBodyValue } from './ast/kept_ast.ts';
import { ASTRegion } from './ast/ast_region.ts';
import { ASTChunkRelease } from './ast/ast_release.ts';
import { astChunkOf } from './ast/ast_words.ts';
import { ASTWriter } from './ast/ast_writer.ts';
import type { ComposedStatement, StatementHole } from './composed_statement.ts';
import { InternedMark } from './interned_mark.ts';
import { KeptStatement } from './kept_statement.ts';
import { StaleInternedMarkError } from './interned_mark_errors.ts';
import { QueryInterningTableDisposedError } from './query_interning_table_errors.ts';
import { nodeAccounting } from './node_accounting.ts';
import type { CachedQuery, QueryNode, UncachedQuery } from './query_node.ts';
import { MAX_INTERNING_LEVEL, QueryNodeBase, type QueryNodeClass } from './query_node_base.ts';
import { QuerySyntax, type QuerySyntaxPosition } from './query_syntax.ts';
import type { SQLDialect } from './sql_dialect.ts';

/** A node that an interning table holds. */
export type InternedQueryNode = QueryNodeBase<string, unknown>;

/**
 * Creates the builders of a table. `query_node.ts` supplies it, because the
 * builders construct every node class.
 */
export interface QueryBuilderFactory {
  /** The builders that read the chain of `table` and store new nodes in `storage`, `table` or an ancestor of it. */
  cached(table: QueryInterningTable, storage: QueryInterningTable): CachedQuery;
  /** The builders that read the chain of `table` and store nothing. */
  uncached(table: QueryInterningTable): UncachedQuery;
}

/**
 * One cache of an interning table: the nodes of one node class by exact key
 * or by text key, or the syntaxes of one position by text. Key: the exact
 * key, the text key or the text. Bound: none. An entry is disposed by
 * {@link QueryInterningTable.release}. A read returns the entry of this cache,
 * or else the entry of the same cache in the nearest ancestor table that
 * holds one.
 */
class InternedEntries<V extends object> {
  readonly #parent: InternedEntries<V> | null;
  readonly #entries = new Map<string, V>();
  #keyCharacters = 0;

  constructor(name: QueryCacheName, parent: InternedEntries<V> | null) {
    this.#parent = parent;
    observeQueryCache(name, this);
  }

  /** The entries this cache holds, without those of the ancestor tables. */
  get size(): number {
    return this.#entries.size;
  }

  /** UTF-16 code units in the keys this cache holds. */
  get keyCharacters(): number {
    return this.#keyCharacters;
  }

  /** Whether this cache and the caches of the ancestor tables hold no entry, so that every read misses. */
  get empty(): boolean {
    return this.#entries.size === 0 && (this.#parent === null || this.#parent.empty);
  }

  /** The entry of `key` in this cache, or else in the caches of the ancestor tables, nearest first. */
  get(key: string): V | undefined {
    return this.#entries.get(key) ?? this.#parent?.get(key);
  }

  set(key: string, value: V): void {
    this.#entries.set(key, value);
    this.#keyCharacters += key.length;
  }

  /** Whether this cache holds `value` under `key`, without the caches of the ancestor tables. */
  holds(key: string, value: V): boolean {
    return this.#entries.get(key) === value;
  }

  values(): IterableIterator<V> {
    return this.#entries.values();
  }

  /**
   * The number of entries for which `marked` returns `false`. With `release`,
   * the cache deletes them.
   */
  unmarked(marked: (entry: V) => boolean, release: boolean): number {
    let count = 0;
    for (const [key, entry] of this.#entries) {
      if (marked(entry)) {
        continue;
      }
      count++;
      if (release) {
        this.#entries.delete(key);
        this.#keyCharacters -= key.length;
      }
    }
    return count;
  }
}

/** The caches of one node class in one table. */
interface InternedClass {
  readonly kind: string;
  readonly byExactKey: InternedEntries<InternedQueryNode>;
  readonly byText: InternedEntries<InternedQueryNode>;
}

/** The telemetry name of a position's syntax cache. */
function syntaxCacheName(position: QuerySyntaxPosition): QueryCacheName {
  return position === 'expression' || position === 'statement' ? position : 'syntax';
}

/**
 * A copy of `text` that shares no storage with a longer string. V8 can keep a
 * substring as a slice of its parent string, such as a value parsed out of a
 * whole document, and a table entry holding the slice keeps the document alive.
 */
function ownedText(text: string): string {
  return JSON.parse(JSON.stringify(text)) as string;
}

/**
 * One layer of interned query nodes and syntaxes: one node per node class and
 * exact key, and one {@link QuerySyntax} per position and text. A table has
 * an optional parent table. The process table is the root: it holds the
 * module constants and is never released. A frame store owns a child of the
 * process table for its documents and resolved nodes.
 *
 * A lookup reads the requesting table first and then each ancestor up to the
 * root, which costs one `Map` lookup per table of the chain until the first
 * hit. A builder names the layer that stores a node no table of the chain
 * holds: the requesting table ({@link cached}) or no table ({@link uncached}).
 *
 * A node stored in a table only holds nodes of that table or of its
 * ancestors. Each interned node records the {@link level} of its table, and
 * a builder that stores in a table builds a node whose body holds an uncached
 * node, or a node of a higher level, uncached. The check compares levels, so
 * it does not detect a node of a table outside the chain that has the same or
 * a lower level; a caller passes a builder only nodes of its own chain.
 *
 * A table has no count bound. Its owner releases the entries that none of
 * its live owners reaches: it passes the owners to a {@link mark} and the
 * mark to {@link release}. {@link nodes} and {@link syntaxes} list the
 * entries.
 *
 * A table owns the region of the AST fragments that its entries keep
 * ({@link astWriter}). A release drops the fragments of the entries it
 * deletes and frees a chunk of the region that holds no other fragment once
 * the statement ASTs that were open at the release are closed
 * ({@link openStatement}). The owner of a table other than the process table
 * disposes it, which disposes the region.
 */
export class QueryInterningTable implements Disposable {
  /** The table that a lookup reads after this table; `null` for the process table. */
  readonly parent: QueryInterningTable | null;
  /** The number of tables in the chain from the process table to this table: 1 for the process table. */
  readonly level: number;
  readonly #kindOf: (NodeClass: unknown) => string | undefined;
  readonly #builders: QueryBuilderFactory;
  readonly #classes = new Map<unknown, InternedClass>();
  readonly #syntaxes = new Map<QuerySyntaxPosition, InternedEntries<QuerySyntax>>();
  /**
   * The writer of the kept region, which holds the AST fragments that the
   * nodes and syntaxes of this table and the templates of
   * {@link #keptTemplates} keep; `null` until the first {@link astWriter}
   * read and after the table is disposed.
   */
  #astWriter: ASTWriter | null = null;
  #disposed = false;
  /** Decides when a chunk of the kept region that a release emptied is freed. */
  readonly #chunkRelease = new ASTChunkRelease();
  /**
   * The templates whose prepared body keeps an AST fragment in the kept
   * region of this table. A template is not an entry of a table, so the
   * table lists the ones whose fragment a release must drop. Key: none; a
   * template is listed once, when {@link keepTemplateAST} keeps its fragment.
   * Bound: the templates with a fragment in the region. A {@link release}
   * removes a template that the mark did not visit and drops its fragment.
   */
  #keptTemplates: KeptASTTemplate[] = [];
  /**
   * The statements whose fragments their owners composed into the kept
   * region of this table ({@link keepStatementAST}). Key: none; a statement
   * is listed once at its `keptIndex`. The list contains statements with
   * fragments in the region. {@link release} removes statements that the
   * mark did not visit. {@link releaseStatementAST} removes statements that
   * their owners replaced. Both methods drop the removed statements'
   * fragments.
   */
  readonly #keptStatements: KeptASTStatement[] = [];
  /**
   * The statement ASTs that the prepared statements of this table share
   * ({@link keepStatement}). It is a cache.
   *
   * - Key: the structural hash of the statement's root fragment, and the
   *   position and name of each `text` hole ({@link keptStatementKey}).
   * - Owner: this table.
   * - Bound: the distinct statements among the live prepared statements.
   * - Release: an entry leaves when its last user is released
   *   ({@link releaseStatement}) and at the table's disposal.
   */
  readonly #statementsByHash = new Map<string, KeptStatement>();
  /**
   * The cached builders: each returns the one node of its body in the chain
   * of this table, and stores a new node in this table. `cached.syntax`
   * builds leaves over the interned syntax of a position and text.
   */
  readonly cached: CachedQuery;
  /**
   * The uncached builders: each returns the node or the syntax that the
   * chain of this table holds for its body or text, and otherwise builds a
   * new one that no table stores.
   */
  readonly uncached: UncachedQuery;

  private constructor(
    parent: QueryInterningTable | null,
    kindOf: (NodeClass: unknown) => string | undefined,
    builders: QueryBuilderFactory,
  ) {
    this.parent = parent;
    this.level = parent === null ? 1 : parent.level + 1;
    if (this.level > MAX_INTERNING_LEVEL) {
      throw new RangeError(`An interning table has at most ${MAX_INTERNING_LEVEL - 1} ancestors.`);
    }
    this.#kindOf = kindOf;
    this.#builders = builders;
    this.cached = builders.cached(this, this);
    this.uncached = builders.uncached(this);
  }

  /**
   * The table without a parent, which `query_node.ts` creates once for the
   * process. `kindOf` names the kind of each node class a table holds, and
   * `undefined` for a class it does not hold.
   */
  static root(
    kindOf: (NodeClass: unknown) => string | undefined,
    builders: QueryBuilderFactory,
  ): QueryInterningTable {
    return new QueryInterningTable(null, kindOf, builders);
  }

  /** A new, empty table whose parent is this table. */
  child(): QueryInterningTable {
    return new QueryInterningTable(this, this.#kindOf, this.#builders);
  }

  /**
   * The node of `NodeClass` with `body` that the chain of this table holds,
   * or a new node, which `storage` then holds: this table or an ancestor of
   * it. A body that holds an uncached node, a node of a table below
   * `storage`, or a value without a key gets a new node that no table holds.
   */
  internIn<N extends InternedQueryNode, B>(
    storage: QueryInterningTable,
    NodeClass: QueryNodeClass<N, B>,
    body: B,
  ): N {
    const caches = this.#classOf(NodeClass);
    const stored = storage === this ? caches : storage.#classOf(NodeClass);
    if (caches === undefined || stored === undefined) {
      throw new TypeError('The cached builder builds only node classes that take a body.');
    }
    const text = NodeClass.textKey(body);
    return text !== undefined
      ? QueryNodeBase.internByText(
          NodeClass,
          body,
          text,
          caches.byText,
          stored.byText,
          storage.level,
        )
      : QueryNodeBase.intern(
          NodeClass,
          caches.kind,
          body,
          caches.byExactKey,
          stored.byExactKey,
          storage.level,
        );
  }

  /** {@link internIn} with this table as the storage: the constructor of {@link cached}. */
  readonly intern = <N extends InternedQueryNode, B>(NodeClass: QueryNodeClass<N, B>, body: B): N =>
    this.internIn(this, NodeClass, body);

  /**
   * The node of `NodeClass` with `body` that the chain of this table holds,
   * or a new node that no table holds: the constructor of {@link uncached}.
   * A class that no table of the chain holds a node of gets a new node
   * without a key, because its lookup can only miss.
   */
  readonly probe = <N extends InternedQueryNode, B>(
    NodeClass: QueryNodeClass<N, B>,
    body: B,
  ): N => {
    const caches = this.#classOf(NodeClass);
    if (caches === undefined) {
      return new NodeClass(body);
    }
    const text = NodeClass.textKey(body);
    if (text !== undefined) {
      // The caches of a class hold only nodes of that class.
      const known = caches.byText.get(text) as N | undefined;
      nodeAccounting?.recordLookup(
        'probe',
        known === undefined ? 'miss' : 'hit',
        known,
        caches.byText,
      );
      return known ?? new NodeClass(body);
    }
    if (caches.byExactKey.empty) {
      nodeAccounting?.recordLookup('probe', 'bypass');
      return new NodeClass(body);
    }
    return QueryNodeBase.probe(NodeClass, caches.kind, body, caches.byExactKey, this.level);
  };

  /**
   * The interned syntax of `text` in `position` that the chain of this table
   * holds, or a new syntax, which `storage` then holds: this table or an
   * ancestor of it.
   */
  syntaxIn<P extends QuerySyntaxPosition>(
    storage: QueryInterningTable,
    position: P,
    text: string,
  ): QuerySyntax<P> {
    const syntaxes = this.#syntaxesOf(position);
    // The cache of a position holds only syntaxes of that position.
    const known = syntaxes.get(text) as QuerySyntax<P> | undefined;
    recordQueryCacheLookup(syntaxCacheName(position), known === undefined ? 'miss' : 'hit');
    if (known !== undefined) {
      nodeAccounting?.recordLookup('syntax', 'hit', known, syntaxes);
      return known;
    }
    const stored = storage === this ? syntaxes : storage.#syntaxesOf(position);
    const owned = ownedText(text);
    const syntax = new QuerySyntax(position, owned, storage);
    stored.set(owned, syntax);
    nodeAccounting?.recordLookup('syntax', 'miss', syntax, stored);
    return syntax;
  }

  /** The interned syntax of `text` in `position` when the chain of this table holds one. */
  knownSyntax<P extends QuerySyntaxPosition>(
    position: P,
    text: string,
  ): QuerySyntax<P> | undefined {
    const syntaxes = this.#syntaxesOf(position);
    // The cache of a position holds only syntaxes of that position.
    return syntaxes.empty ? undefined : (syntaxes.get(text) as QuerySyntax<P> | undefined);
  }

  /** The nodes this table holds, without those of its ancestors. Entries may be deleted while iterating. */
  *nodes(): IterableIterator<InternedQueryNode> {
    for (const { byExactKey, byText } of this.#classes.values()) {
      yield* byExactKey.values();
      yield* byText.values();
    }
  }

  /** The syntaxes this table holds, without those of its ancestors. Entries may be deleted while iterating. */
  *syntaxes(): IterableIterator<QuerySyntax> {
    for (const syntaxes of this.#syntaxes.values()) {
      yield* syntaxes.values();
    }
  }

  /** The number of nodes and syntaxes this table holds, without those of its ancestors. */
  get size(): number {
    let size = 0;
    for (const { byExactKey, byText } of this.#classes.values()) {
      size += byExactKey.size + byText.size;
    }
    for (const syntaxes of this.#syntaxes.values()) {
      size += syntaxes.size;
    }
    return size;
  }

  /** Whether this table holds `entry`, without its ancestors. */
  holds(entry: InternedQueryNode | QuerySyntax): boolean {
    if (entry instanceof QuerySyntax) {
      return this.#syntaxes.get(entry.position)?.holds(entry.text, entry) ?? false;
    }
    const caches = this.#classes.get(entry.constructor);
    if (caches === undefined) {
      return false;
    }
    const NodeClass = entry.constructor as QueryNodeClass<InternedQueryNode, unknown>;
    const text = NodeClass.textKey(entry.body);
    return text !== undefined
      ? caches.byText.holds(text, entry)
      : caches.byExactKey.holds(entry.exactKey, entry);
  }

  /**
   * The table of the chain of this table that has `level`, which is the
   * table that stores a node with that interning level
   * (`QueryNodeBase.internedLevel`).
   */
  atLevel(level: number): QueryInterningTable {
    if (level === this.level) {
      return this;
    }
    if (level < 1 || this.parent === null) {
      throw new RangeError(`The chain of the table has no table of level ${level}.`);
    }
    return this.parent.atLevel(level);
  }

  /**
   * The writer of this table's kept region. A dialect writes with it the AST
   * fragment that a node or a syntax of this table keeps (`keepAST`), and
   * the fragment of a template's prepared body ({@link keepTemplateAST}).
   * The region is created on the first read. The region of the process
   * table is never freed: it grows with the number of distinct nodes,
   * syntaxes and templates that the process table stores, which are the
   * constants of modules. A template that code builds for one query must
   * not keep its body there (see `QueryTemplate`).
   * @throws {QueryInterningTableDisposedError} when the table was disposed.
   */
  get astWriter(): ASTWriter {
    if (this.#disposed) {
      throw new QueryInterningTableDisposedError();
    }
    return (this.#astWriter ??= new ASTWriter(ASTRegion.create(true)));
  }

  /**
   * The kept region, or `null` when no fragment was kept in it yet or the
   * table was disposed. A statement that references a kept fragment of this
   * table lists the region.
   */
  get astRegion(): ASTRegion | null {
    return this.#astWriter?.region ?? null;
  }

  /** Whether the owner disposed the table. A disposed table keeps no fragment. */
  get disposed(): boolean {
    return this.#disposed;
  }

  /**
   * Keeps `fragment`, which {@link astWriter} wrote, as the AST fragment of
   * the prepared body of `template` in `dialect`: the body with a hole for
   * each slot index of `holes`, in ascending order, in the position of the
   * same index of `kinds` (`KeptBodyAST.kinds`), with the values that the
   * body fixes (`KeptBodyAST.values`). A release of this table
   * drops it when its mark did not visit the template. The process table
   * keeps the fragment of a template that more than one store can reach.
   * @throws KeptByOtherDialectError when the template keeps a fragment of another dialect.
   */
  keepTemplateAST(
    template: KeptASTTemplate,
    dialect: SQLDialect,
    fragment: ASTFragment,
    holes: readonly number[],
    kinds: readonly number[],
    values: readonly KeptBodyValue[],
  ): void {
    const listed = template.keptAST(dialect) !== undefined;
    template.keepAST(dialect, fragment, holes, kinds, values);
    if (!listed) {
      this.#keptTemplates.push(template);
    }
  }

  /**
   * Lists `statement`, whose owner composed its fragments into this table's
   * kept region. A release drops the fragments if its mark does not visit
   * the statement. The owner passes a replaced statement to
   * {@link releaseStatementAST}.
   */
  keepStatementAST(statement: KeptASTStatement): void {
    if (this.#disposed) {
      throw new QueryInterningTableDisposedError();
    }
    statement.keptIndex = this.#keptStatements.length;
    this.#keptStatements.push(statement);
  }

  /**
   * Removes the replaced `statement` from the list and drops its fragments
   * (`KeptASTStatement.dropAST`). A chunk with no other fragments is freed
   * after open statement ASTs close. An execution that opened `statement`
   * can therefore read its fragments until it finishes. The method moves
   * the last listed statement into the vacated index and takes constant
   * time apart from dropping fragments.
   * @throws {TypeError} when the table does not list `statement`.
   */
  releaseStatementAST(statement: KeptASTStatement): void {
    const listed = this.#keptStatements;
    const index = statement.keptIndex;
    if (listed[index] !== statement) {
      throw new TypeError('The interning table does not list the statement.');
    }
    const last = listed.pop()!;
    if (last !== statement) {
      listed[index] = last;
      last.keptIndex = index;
    }
    statement.keptIndex = -1;
    this.dropFragments(statement.dropAST());
  }

  /** The number of statements currently listed by {@link keepStatementAST}. */
  get keptStatementCount(): number {
    return this.#keptStatements.length;
  }

  /**
   * Returns the kept AST for `composed` and counts the caller as a user.
   * Entries are keyed by root hash and the position and name of each `text`
   * hole. A cache hit reuses the entry without writing to the kept region. A
   * miss copies the root and its reachable fragments into that region. The
   * caller registers the owner with {@link keepStatementAST}; release then
   * calls {@link releaseStatement}. The caller disposes `composed` and its
   * region. If copying fails, this method drops partial output and adds no
   * entry.
   * @throws {QueryInterningTableDisposedError} when the table was disposed.
   */
  keepStatement(composed: ComposedStatement, source: QueryNode): KeptStatement {
    if (this.#disposed) {
      throw new QueryInterningTableDisposedError();
    }
    const { root, regions } = composed.statement;
    const hash = root.hash;
    const key = keptStatementKey(hash, composed.holes);
    let kept = this.#statementsByHash.get(key);
    if (kept === undefined) {
      const region = this.astWriter.region;
      const writer = ASTWriter.recording(region);
      let copied: { root: ASTFragment; copies: ASTFragment[] };
      try {
        copied = writer.copyReachable(root, composed.written);
      } catch (error) {
        this.dropFragments(writer.written);
        throw error;
      }
      kept = new KeptStatement(
        key,
        hash,
        this,
        copied.root,
        copied.copies,
        [region, ...regions.slice(1).filter((referenced) => referenced !== region)],
        composed,
        source,
      );
      this.#statementsByHash.set(key, kept);
    }
    kept.users++;
    return kept;
  }

  /**
   * Releases one user of `kept`. Returns its fragments when this was the last
   * user, removing the entry from the table; otherwise returns an empty list.
   */
  releaseStatement(kept: KeptStatement): readonly ASTFragment[] {
    if (--kept.users > 0) {
      return [];
    }
    if (this.#statementsByHash.get(kept.key) === kept) {
      this.#statementsByHash.delete(kept.key);
    }
    return kept.fragments;
  }

  /**
   * Drops `fragments`, fragments of the kept region of this table that no
   * entry keeps, such as those of a composition that failed: a chunk that
   * holds no other fragment is freed once the statements open now are
   * closed. A fragment of another region is left alone.
   */
  dropFragments(fragments: readonly ASTFragment[]): void {
    const region = this.#astWriter?.region;
    if (region === undefined) {
      return;
    }
    const emptied: number[] = [];
    for (const fragment of fragments) {
      if (fragment.region === region && region.drop(fragment)) {
        emptied.push(astChunkOf(fragment.offset));
      }
    }
    this.#chunkRelease.release(region, emptied);
  }

  /**
   * Counts one statement AST that can reference a kept fragment of this
   * table as open, and returns the token that {@link closeStatement} takes.
   * The execution that composes the statement opens it and closes it when it
   * has its result.
   */
  openStatement(): number {
    return this.#chunkRelease.open();
  }

  /** Counts the statement AST that {@link openStatement} returned `token` for as closed. */
  closeStatement(token: number): void {
    this.#chunkRelease.close(token);
  }

  /**
   * The statement ASTs that are open on this table now. A release frees no
   * chunk that it or a later release listed while a statement that opened
   * before it stays open, so a statement that its composer never disposes
   * holds those chunks for as long as the table lives. Nothing detects such
   * a statement; the fleet benchmark reports this count after each
   * occurrence, where it is `0`.
   */
  get openStatements(): number {
    return this.#chunkRelease.openStatements;
  }

  /**
   * Clears the kept AST fragment of every entry and listed template, unlists
   * the kept statements and disposes the kept region. The owner calls this
   * method when no open statement AST references a table fragment. Disposal
   * does not check this condition. Reading an open statement afterwards
   * throws `ASTRegionDisposedError`. The entries remain usable as nodes, but
   * they no longer keep fragments.
   */
  [Symbol.dispose](): void {
    if (this.parent === null) {
      throw new TypeError('The process table is never disposed.');
    }
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    for (const node of this.nodes()) {
      node.dropAST();
    }
    for (const syntax of this.syntaxes()) {
      syntax.dropAST();
    }
    for (const template of this.#keptTemplates) {
      template.dropAST();
    }
    this.#keptTemplates = [];
    for (const statement of this.#keptStatements) {
      statement.keptIndex = -1;
      statement.dropAST();
    }
    this.#keptStatements.length = 0;
    this.#statementsByHash.clear();
    this.#astWriter?.region[Symbol.dispose]();
    this.#astWriter = null;
  }

  /**
   * A new mark of this table. The caller passes each live owner of the
   * table's entries to `InternedMark.value` and then the mark to
   * {@link release}.
   */
  mark(): InternedMark {
    return new InternedMark(this);
  }

  /**
   * Deletes the nodes and syntaxes of this table that `mark` did not visit
   * and returns their number. A released node stays usable and keeps its
   * level; a later build of an equal body or text stores a new entry.
   *
   * The release clears the kept AST fragment of each entry it deletes and of
   * each template of {@link keepTemplateAST} that `mark` did not visit, and
   * drops the fragments of each statement of {@link keepStatementAST} that
   * `mark` did not visit. A
   * chunk of the kept region that holds no other fragment is freed when the
   * statement ASTs that are open now are closed ({@link openStatement}).
   * @throws {StaleInternedMarkError} when a mark was created after `mark`.
   */
  release(mark: InternedMark): number {
    return this.#unmarked(mark, true);
  }

  /**
   * The number of nodes and syntaxes of this table that `mark` did not
   * visit, which a benchmark reports.
   * @throws {StaleInternedMarkError} when a mark was created after `mark`.
   */
  unreached(mark: InternedMark): number {
    return this.#unmarked(mark, false);
  }

  #unmarked(mark: InternedMark, release: boolean): number {
    if (!mark.latest || mark.table !== this) {
      throw new StaleInternedMarkError();
    }
    const region = this.#astWriter?.region;
    /** The indexes of the chunks of the kept region that the release emptied. */
    const emptied: number[] = [];
    const drop = (fragment: ASTFragment | undefined): void => {
      // An entry keeps only a fragment that this table's writer wrote.
      if (fragment !== undefined && fragment.region === region && region.drop(fragment)) {
        emptied.push(astChunkOf(fragment.offset));
      }
    };
    const markedNode = (node: InternedQueryNode): boolean => {
      const marked = QueryNodeBase.markedIn(node, mark);
      if (release && !marked) {
        drop(node.dropAST());
      }
      return marked;
    };
    const markedSyntax = (syntax: QuerySyntax): boolean => {
      const marked = syntax.markedIn(mark);
      if (release && !marked) {
        drop(syntax.dropAST());
      }
      return marked;
    };
    let count = 0;
    for (const { byExactKey, byText } of this.#classes.values()) {
      count += byExactKey.unmarked(markedNode, release) + byText.unmarked(markedNode, release);
    }
    for (const syntaxes of this.#syntaxes.values()) {
      count += syntaxes.unmarked(markedSyntax, release);
    }
    if (release) {
      this.#keptTemplates = this.#keptTemplates.filter((template) => {
        const marked = template.markedIn(mark);
        if (!marked) {
          drop(template.dropAST());
        }
        return marked;
      });
      const listed = this.#keptStatements;
      let kept = 0;
      for (const statement of listed) {
        if (statement.markedIn(mark)) {
          statement.keptIndex = kept;
          listed[kept++] = statement;
        } else {
          statement.keptIndex = -1;
          for (const fragment of statement.dropAST()) {
            drop(fragment);
          }
        }
      }
      listed.length = kept;
      if (region !== undefined) {
        this.#chunkRelease.release(region, emptied);
      }
    }
    return count;
  }

  /**
   * The caches of `NodeClass`, created on the first read with those of every
   * ancestor table; `undefined` for a class no table holds.
   */
  #classOf(NodeClass: unknown): InternedClass | undefined {
    let caches = this.#classes.get(NodeClass);
    if (caches === undefined) {
      const kind = this.#kindOf(NodeClass);
      if (kind === undefined) {
        return undefined;
      }
      const parent = this.parent === null ? undefined : this.parent.#classOf(NodeClass);
      caches = {
        kind,
        byExactKey: new InternedEntries('node', parent?.byExactKey ?? null),
        byText: new InternedEntries('node', parent?.byText ?? null),
      };
      this.#classes.set(NodeClass, caches);
    }
    return caches;
  }

  /** The syntax cache of `position`, created on the first read with that of every ancestor table. */
  #syntaxesOf(position: QuerySyntaxPosition): InternedEntries<QuerySyntax> {
    let syntaxes = this.#syntaxes.get(position);
    if (syntaxes === undefined) {
      syntaxes = new InternedEntries(
        syntaxCacheName(position),
        this.parent === null ? null : this.parent.#syntaxesOf(position),
      );
      this.#syntaxes.set(position, syntaxes);
    }
    return syntaxes;
  }
}

/**
 * Returns the root hash and the position and name of each `text` hole.
 * Unreadable text can read parameter names that do not appear in the root,
 * so those holes must be included in the key.
 */
function keptStatementKey(hash: string, holes: readonly StatementHole[]): string {
  let key = hash;
  for (let position = 0; position < holes.length; position++) {
    const hole = holes[position]!;
    if ('text' in hole) {
      key += `|${position}:${hole.text.name}`;
    }
  }
  return key;
}
