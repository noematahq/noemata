import { recordQueryCacheLookup } from '@noemata/telemetry';
import type { ASTFragment } from './ast/ast_fragment.ts';
import { droppedFragment, keptFragment, RELEASED_AST, type KeptASTField } from './ast/kept_ast.ts';
import type { ComposedStatement, StatementASTOptions } from './composed_statement.ts';
import type { QueryRenderer } from './query_renderer.ts';
import type { SQLDialect } from './sql_dialect.ts';
import type { InternedMark } from './interned_mark.ts';
import { NodeKeys } from './node_keys.ts';
import { nodeAccounting } from './node_accounting.ts';
import { ALL_NODE_KINDS, NodeKinds } from './node_kinds.ts';
import type { FreePlaceholder, FreePlaceholderDialect } from './free_placeholders.ts';
import type { QueryExpressionNode, QueryNode, QueryRelationNode } from './query_node.ts';
import type { ParseContext } from './parse_context.ts';
import type { QueryParser } from './query_parser.ts';
import type { QueryNodeVisitor } from './query_node_visitor.ts';
import type { NodeContext } from './node_context.ts';
import { QueryNodeKeyError } from './query_node_key_error.ts';
import { QueryNodeText } from './query_node_text.ts';

/** A native, authored, or invocation node is at or below the node, so its structural key is not its exact key. */
const WRAPPED = 1;
/** The body holds a value without an exact key; see {@link QueryNodeText}. */
const REFUSED = 2;
/**
 * The number of bits of a node's key flags below the level of its interning
 * table. The level is 0 for an uncached node and the `level` of the table
 * that stores the node otherwise: 1 for the process table. A node gets its
 * level from {@link QueryNodeBase.intern}, {@link QueryNodeBase.internByText},
 * or {@link QueryNodeBase.adoptInterned}. `intern` also sets its keys; the
 * other two leave them to be computed on the first read.
 */
const LEVEL_SHIFT = 2;
/** The level of a node's table holds three bits of its key flags. */
const LEVEL_MASK = 7;
/** The greatest level of an interning table: the greatest value of the level bits. */
export const MAX_INTERNING_LEVEL = LEVEL_MASK;
/**
 * The number of bits of a node's key flags below its mark stamp: the epoch
 * of the latest `InternedMark` that visited the node, in 25 bits, and 0 for
 * a node that no mark visited. The flags stay below 2^30, so V8 stores them
 * as a small integer.
 */
const MARK_SHIFT = 5;
/** The bits of a node's key flags below its mark stamp. */
const UNSTAMPED = (1 << MARK_SHIFT) - 1;

/**
 * A bit of a node's kind bitset beside the {@link NodeKinds} groups: the
 * node is not {@link QueryNodeBase.closed}. A parent reads it from its
 * children, so one walk of a body computes the groups and whether the body
 * is closed.
 */
const OPEN = 1 << 30;

/**
 * A bit of a node's own kind bitset, which no parent unions: the node reads
 * as another node (see {@link QueryNodeBase.readsThrough}).
 */
const READS_THROUGH = 1 << 29;

/** A node class whose constructor takes a body and provides hooks for cached construction. */
export interface QueryNodeClass<N, B> {
  new (body: B): N;
  writePayload(text: QueryNodeText, body: B): void;
  hashBody(text: QueryNodeText, kind: string, body: B): string;
  holdsUncachedNode(body: B, level: number): boolean;
  textKey(body: B): string | undefined;
}

/**
 * The nodes of one node class in one interning table, which
 * {@link QueryNodeBase.intern} and {@link QueryNodeBase.internByText} read
 * and store in. `get` also reads the ancestor tables.
 */
export interface QueryNodeCache {
  /** Retained nodes, which node accounting reads. */
  readonly size: number;
  get(key: string): QueryNodeBase<string, unknown> | undefined;
  set(key: string, node: QueryNodeBase<string, unknown>): unknown;
}

/** Computes {@link QueryNodeBase.freePlaceholders}; `free_placeholders.ts` sets it when it loads. */
let collectFreePlaceholders:
  ((node: QueryNode, dialect: FreePlaceholderDialect) => readonly FreePlaceholder[]) | undefined;

/**
 * Sets the computation of {@link QueryNodeBase.freePlaceholders}.
 * `free_placeholders.ts` sets it, and its walk imports modules that import
 * this one. `query_dialect.ts` loads it, so it is set before any dialect exists.
 */
export function setFreePlaceholders(
  collect: (node: QueryNode, dialect: FreePlaceholderDialect) => readonly FreePlaceholder[],
): void {
  collectFreePlaceholders = collect;
}

/**
 * Returns the node of `NodeClass` with `body` that the process table holds,
 * and otherwise a new node; `query_node.ts` sets it when it loads.
 */
let probeNode:
  | (<N extends QueryNodeBase<string, unknown>, B>(NodeClass: QueryNodeClass<N, B>, body: B) => N)
  | undefined;

/**
 * Sets the lookup {@link QueryNodeBase.withBody} builds a node with.
 * `query_node.ts` sets it to the probe of the process table.
 */
export function setNodeProbe(
  probe: <N extends QueryNodeBase<string, unknown>, B>(
    NodeClass: QueryNodeClass<N, B>,
    body: B,
  ) => N,
): void {
  probeNode = probe;
}

/** Maps one child node of a query node, given the argument the caller passed. */
export type QueryChildMap<A> = (
  child: QueryNodeBase<string, unknown>,
  arg: A,
) => QueryNodeBase<string, unknown>;

/** Tests one child node of a query node, given the argument the caller passed. */
export type QueryChildTest<A> = (child: QueryNode, arg: A) => boolean;

/** The children of a node without child nodes. */
export const NO_CHILDREN: readonly QueryNode[] = Object.freeze([]);

/**
 * A query node's grammar kind and syntax body. A node keeps the values its
 * methods derive from its syntax as private members. Replace a node when its
 * syntax changes. Each kind has a subclass in `query_node.ts`.
 */
export abstract class QueryNodeBase<K extends string, U> {
  readonly kind: K;
  readonly body: U;
  /**
   * Whether the node and every node below it hold no value that a compile
   * binds: no slot, no parameter, no raw text with parameters or a level
   * context, and no level whose context holds a window, filters or another
   * compile input. Equal closed trees are interchangeable, so work over a
   * closed node is constant for its lifetime and may be kept on it. Set on
   * construction from the body by the class's {@link closedBody}.
   */
  get closed(): boolean {
    return (this.#kinds & OPEN) === 0;
  }
  /** The {@link NodeKinds} groups at or below the node, and {@link OPEN}; see {@link kinds}. */
  readonly #kinds: number;
  /**
   * {@link WRAPPED} and {@link REFUSED}, the level of the node's table
   * ({@link LEVEL_SHIFT}) and the node's mark stamp ({@link MARK_SHIFT}).
   * {@link WRAPPED} and {@link REFUSED} are known once the structural key is
   * set; for a wrapped node, {@link REFUSED} is known once the exact key is.
   */
  #keyFlags = 0;
  /**
   * The keys of the node: `null` before the node computes a key; the key
   * string when the exact key is also the structural key and the node keeps
   * no refusal and no AST fragment, which holds for most keyed nodes; and a
   * {@link NodeKeys} record otherwise ({@link #recordOf}).
   *
   * The record holds the AST fragment of the node's subtree that a dialect
   * keeps on the node. Owner: the interning table that stores the node,
   * whose kept region holds the fragment. Key: the node, for one dialect at a
   * time. Release: `QueryInterningTable.release` drops it with the node
   * ({@link dropAST}). The fragment references only fragments that syntaxes
   * and templates below the node keep. The node's body holds those, so a
   * mark that reaches the node reaches them and passes no value for the
   * fragment.
   */
  #keys: string | NodeKeys | null = null;

  /** The key record of `node`, allocated on the first write that a key string cannot hold. */
  static #recordOf(node: QueryNodeBase<string, unknown>): NodeKeys {
    const keys = node.#keys;
    if (keys instanceof NodeKeys) {
      return keys;
    }
    return (node.#keys =
      typeof keys === 'string' ? new NodeKeys(keys, keys) : new NodeKeys(undefined, undefined));
  }

  /** The exact key of `node`, or `undefined` before it is computed. */
  static #exactKeyOf(node: QueryNodeBase<string, unknown>): string | undefined {
    const keys = node.#keys;
    return typeof keys === 'string' ? keys : keys?.exact;
  }

  /** The structural key of `node`, or `undefined` before it is computed. */
  static #structuralKeyOf(node: QueryNodeBase<string, unknown>): string | undefined {
    const keys = node.#keys;
    return typeof keys === 'string' ? keys : keys?.structural;
  }

  /** The refusal of `node`, which a node keeps with its {@link REFUSED} flag. */
  static #refusalOf(node: QueryNodeBase<string, unknown>): string | undefined {
    const keys = node.#keys;
    return keys instanceof NodeKeys ? keys.refusal : undefined;
  }

  /**
   * The structural key that {@link keepStructuralKey} kept on `node`, or
   * `undefined`, for a class whose structural key is not the hash of its own
   * text, such as an invocation.
   */
  protected static keptStructuralKey(node: QueryNodeBase<string, unknown>): string | undefined {
    return QueryNodeBase.#structuralKeyOf(node);
  }

  /**
   * Keeps `key` as the structural key of `node`, a node that is not its own
   * structural node ({@link isOwnStructure}), and returns it.
   */
  protected static keepStructuralKey(node: QueryNodeBase<string, unknown>, key: string): string {
    QueryNodeBase.#recordOf(node).structural = key;
    return key;
  }

  /** The kept AST field of `node`. */
  static #astOf(node: QueryNodeBase<string, unknown>): KeptASTField {
    const keys = node.#keys;
    return keys instanceof NodeKeys ? keys.ast : undefined;
  }

  /** Sets `key` as the exact and the structural key of `node`. */
  static #setKey(node: QueryNodeBase<string, unknown>, key: string): void {
    const keys = node.#keys;
    if (keys instanceof NodeKeys) {
      keys.exact = key;
      keys.structural = key;
    } else {
      node.#keys = key;
    }
  }

  // The writers are created on first use: `query_node_text.ts` imports this
  // module, so its class may not be initialized yet when this class is.
  static #exactWriter: QueryNodeText | undefined;
  static #structuralWriter: QueryNodeText | undefined;
  static #internWriter: QueryNodeText | undefined;

  /** Writes exact own texts: a child writes its exact key. */
  static get #exactText(): QueryNodeText {
    return (QueryNodeBase.#exactWriter ??= new QueryNodeText((child, text) => {
      const key = QueryNodeBase.#exact(child);
      if ((child.#keyFlags & REFUSED) !== 0) {
        text.refusal ??= QueryNodeBase.#refusalOf(child);
      }
      return key;
    }));
  }

  /**
   * Writes structural own texts: a child writes its structural key. The
   * writer records whether the text reaches a native, authored, or invocation
   * node, and the refusal of a child whose exact key is its structural key.
   */
  static get #structuralText(): QueryNodeText {
    return (QueryNodeBase.#structuralWriter ??= new QueryNodeText((child, text) => {
      if (!child.isOwnStructure()) {
        text.wrapped = true;
        if (!child.structureFinal) {
          text.unread = true;
        }
        return child.structuralKey;
      }
      const key = QueryNodeBase.#structural(child);
      const flags = child.#keyFlags;
      if ((flags & WRAPPED) !== 0) {
        text.wrapped = true;
      } else if ((flags & REFUSED) !== 0) {
        text.refusal ??= QueryNodeBase.#refusalOf(child);
      }
      return key;
    }));
  }

  /**
   * Builds a node of `kind` with `body`. Its {@link kinds} and {@link closed}
   * are computed from the body by its class's {@link ownKinds},
   * {@link bodyKinds}, and {@link closedBody}, unless the subclass passes
   * them: an invocation computes them from its template and arguments.
   */
  constructor(kind: K, body: U, kinds?: number, closed?: boolean) {
    this.kind = kind;
    this.body = body;
    const NodeClass = this.constructor as typeof QueryNodeBase;
    if (kinds === undefined || closed === undefined) {
      const below = NodeClass.bodyKinds(body);
      kinds = (below & ALL_NODE_KINDS) | NodeClass.ownKinds(body);
      closed = NodeClass.closedBody(body, below);
      if (closed) {
        // A closed node holds no slot, such as an object node that keeps a prepared body.
        kinds &= ~NodeKinds.slot;
      }
    }
    if (NodeClass.transparent) {
      kinds |= READS_THROUGH;
    }
    this.#kinds = closed ? kinds : kinds | OPEN;
    nodeAccounting?.recordNode(this);
  }

  /**
   * Whether nodes of this class read as another node: a slot as its value, an
   * invocation as its prepared body, a text leaf as its parse, and an
   * authored node as its expression. A reader sees the node it reads as, and
   * a visitor's handler never receives such a node.
   */
  protected static readonly transparent: boolean = false;

  /**
   * Whether the node reads as another node (see {@link transparent}): one bit
   * test, so a reader of a node that reads as itself allocates nothing.
   */
  get readsThrough(): boolean {
    return (this.#kinds & READS_THROUGH) !== 0;
  }

  /**
   * The node this node reads as without a template environment: an
   * authored node's expression, a parsed text leaf's parse, and the node
   * itself otherwise. A slot and an invocation read through their
   * environment, which `NodeContext.read` resolves.
   */
  protected get readsAs(): QueryNodeBase<string, unknown> {
    return this;
  }

  /**
   * The node a reader sees in place of `node` without a template
   * environment: {@link readsAs} until the node reads as itself. A slot or an
   * invocation is returned as it is.
   */
  static readThrough<N extends QueryNodeBase<string, unknown>>(node: N): N {
    return QueryNodeBase.#readThrough(node, false);
  }

  /**
   * {@link readThrough} that stops at a text leaf, for a reader of text as
   * written, such as the `ALL` of `ORDER BY ALL`, which a parse elsewhere
   * may have read to a name.
   */
  /**
   * Parses `node` in place ({@link parse}) and returns the node a reader sees
   * in its place ({@link readThrough}): an authored node's expression, or a
   * text leaf's parse. A caller that builds on the parsed expression, such as
   * a cached builder, reads it without the authored node's pointer.
   */
  static parseThrough<N extends QueryNodeBase<string, unknown>>(node: N, context: ParseContext): N {
    node.parseTree(context);
    return QueryNodeBase.readThrough(node);
  }

  static readThroughToText<N extends QueryNodeBase<string, unknown>>(node: N): N {
    return QueryNodeBase.#readThrough(node, true);
  }

  static #readThrough<N extends QueryNodeBase<string, unknown>>(node: N, toText: boolean): N {
    let current: QueryNodeBase<string, unknown> = node;
    while ((current.#kinds & READS_THROUGH) !== 0 && !(toText && current.kind === 'syntax')) {
      const next = current.readsAs;
      if (next === current) {
        break;
      }
      current = next;
    }
    // A node reads as a node of its position.
    return current as N;
  }

  /**
   * {@link readsAs} of `node`, for the readers that resolve slots and
   * invocations. With `parser`, a text leaf that no dialect has read is
   * parsed in place first (see `QuerySyntaxNode.parseIn`).
   */
  static readsAsOf<N extends QueryNodeBase<string, unknown>>(
    node: N,
    parser: QueryParser | null = null,
  ): N {
    if (parser !== null && node.kind === 'syntax') {
      node.parseIn(parser.context);
    }
    // A node reads as a node of its position.
    return node.readsAs as N;
  }

  /**
   * The {@link NodeKinds} groups of the node and of every node below it,
   * computed when the node is constructed. A text leaf carries only
   * {@link NodeKinds.text}: a walk that looks inside text reads the leaf's
   * parse, whose bitset is its own. See `node_kinds.ts`.
   */
  get kinds(): number {
    return this.#kinds & ALL_NODE_KINDS;
  }

  /** The {@link NodeKinds} groups of a node of this class with `body`, without the nodes below it. */
  static ownKinds(_body: unknown): number {
    return 0;
  }

  /**
   * The kind bitsets of the nodes below a node of this class with `body`,
   * together with {@link OPEN} when one of them is not closed. By default,
   * those of every node reached through the body's arrays and own object
   * properties ({@link kindsIn}). A class whose body holds data that is not
   * walked, or a node that its walks do not reach, overrides it.
   */
  static bodyKinds(body: unknown): number {
    return QueryNodeBase.kindsIn(body);
  }

  /**
   * The union of the kind bitsets of the nodes in `value`, reached through
   * its arrays and own object properties without entering the nodes, with
   * {@link OPEN} when one of the nodes is not closed.
   */
  static kindsIn(value: unknown): number {
    if (value instanceof QueryNodeBase) {
      return value.#kinds;
    }
    if (Array.isArray(value)) {
      let kinds = 0;
      for (let index = 0; index < value.length; index++) {
        kinds |= QueryNodeBase.kindsIn(value[index]);
      }
      return kinds;
    }
    if (value === null || typeof value !== 'object') {
      return 0;
    }
    let kinds = 0;
    for (const key in value) {
      if (Object.hasOwn(value, key)) {
        kinds |= QueryNodeBase.kindsIn((value as Record<string, unknown>)[key]);
      }
    }
    return kinds;
  }

  /**
   * Whether a node of this class with `body` is {@link closed}, given
   * `below`, the {@link bodyKinds} of the body. By default, whether every node
   * below is closed. A class whose body holds a value a compile binds
   * overrides it.
   */
  static closedBody(_body: unknown, below: number): boolean {
    return (below & OPEN) === 0;
  }

  /**
   * Whether the node is outside the query grammar. Key texts write such a
   * node inside a body as data and record a refusal for it.
   */
  get isObjectNode(): boolean {
    return false;
  }

  /**
   * The node whose syntax this node's structural key reads: the node itself,
   * or the expression inside a native, authored, or invocation node.
   */
  get structuralNode(): QueryNodeBase<string, unknown> {
    return this;
  }

  /**
   * Whether the node's {@link structuralKey} stays the same. A text leaf that
   * no dialect has read takes its parse's key once one does, so a node whose
   * structural text reaches one does not keep its structural key.
   */
  protected get structureFinal(): boolean {
    return true;
  }

  /**
   * Whether the node is its own {@link structuralNode}. A class whose
   * structural node is built on demand overrides it, so the exact key does
   * not build that node.
   */
  protected isOwnStructure(): boolean {
    return this.structuralNode === this;
  }

  /**
   * The MurmurHash3 key of the node's kind, payload, and the exact keys of
   * its children, as 32 hexadecimal digits. Authored positions are part of
   * the key, and so are a template invocation's template id, prepared body
   * and slot values. A native node's key holds its dialect and the key of its inner
   * node, so two spellings of one expression share a key. A list node's key folds the keys of its elements in order (see
   * `QueryListNode`). Every process computes the same key for a node that
   * holds no invocation; the template id of an invocation holds for one
   * process.
   * Throws {@link QueryNodeKeyError} when the body holds a value the
   * encoding cannot tell apart from another, such as a function, a symbol, a
   * `Map`, or an object node.
   */
  get exactKey(): string {
    const key = QueryNodeBase.#exact(this);
    if ((this.#keyFlags & REFUSED) !== 0) {
      throw new QueryNodeKeyError(
        `A query node body holds ${QueryNodeBase.#refusalOf(this)}, which has no exact key.`,
      );
    }
    return key;
  }

  /**
   * The key of the node's syntax without native wrappers, authored
   * positions, and template invocations: the MurmurHash3 key of
   * {@link structuralText}. It is the exact key when no such node is at or
   * below this node. Resource names hash it.
   */
  get structuralKey(): string {
    const inner = this.structuralNode;
    return inner === this ? QueryNodeBase.#structural(this) : inner.structuralKey;
  }

  /** The text that {@link structuralKey} hashes: the kind, the payload, and the structural keys of the children. */
  structuralText(): string {
    const inner = this.structuralNode;
    if (inner !== this) {
      return inner.structuralText();
    }
    const text = QueryNodeBase.#structuralText;
    const { wrapped, refusal } = text;
    try {
      return this.decodeOwnText(text);
    } finally {
      text.wrapped = wrapped;
      text.refusal = refusal;
    }
  }

  /**
   * The MurmurHash3 key of the node's own text, with each child writing the
   * key that `text` chooses. A class whose key is not the hash of one text
   * overrides it, together with {@link decodeOwnText} and {@link hashBody}.
   */
  protected hashOwnText(text: QueryNodeText): string {
    return text.hash(this);
  }

  /** The text that {@link hashOwnText} hashes. */
  protected decodeOwnText(text: QueryNodeText): string {
    return text.decode(this);
  }

  /**
   * The key that {@link hashOwnText} computes for a node of `kind` with
   * `body`, computed before the node exists, for {@link intern} and
   * {@link probe}. By default, the hash of the payload {@link writePayload}
   * writes.
   */
  static hashBody(text: QueryNodeText, kind: string, body: unknown): string {
    return text.hashPayload(kind, this.writePayload, body);
  }

  /**
   * Whether the node keeps the key that `text` writes for it as a child, so
   * that writing the reference computes nothing.
   */
  protected keepsKeyFor(text: QueryNodeText): boolean {
    return text === QueryNodeBase.#structuralWriter
      ? QueryNodeBase.#structuralKeyOf(this) !== undefined
      : QueryNodeBase.#exactKeyOf(this) !== undefined;
  }

  /**
   * The structural key of a node that is its own {@link structuralNode},
   * computed with its flags on the first read. Without a wrapped node below,
   * the text is the exact text, so the key is also the exact key.
   */
  static #structural(node: QueryNodeBase<string, unknown>): string {
    const kept = QueryNodeBase.#structuralKeyOf(node);
    if (kept !== undefined) {
      return kept;
    }
    const text = QueryNodeBase.#structuralText;
    const { wrapped, refusal, unread } = text;
    text.wrapped = false;
    text.refusal = undefined;
    text.unread = false;
    let reachesUnread = false;
    try {
      const key = node.hashOwnText(text);
      reachesUnread = text.unread;
      if (reachesUnread) {
        // A text leaf below takes its parse's key once a dialect reads it.
        return key;
      }
      if (text.wrapped) {
        node.#keyFlags |= WRAPPED;
        QueryNodeBase.#recordOf(node).structural = key;
      } else if (text.refusal !== undefined) {
        node.#keyFlags |= REFUSED;
        const keys = QueryNodeBase.#recordOf(node);
        keys.refusal = text.refusal;
        keys.exact = key;
        keys.structural = key;
      } else {
        QueryNodeBase.#setKey(node, key);
      }
      return key;
    } finally {
      text.wrapped = wrapped;
      text.refusal = refusal;
      // A node whose key is not kept leaves its parent's key unkept too.
      text.unread = unread || reachesUnread;
    }
  }

  static #payloadWriter: QueryNodeText | undefined;
  /** The child keys of the payload {@link structuralPayloadKey} or {@link structuralPayloadText} is writing; `undefined` outside it. */
  static #payloadChildKey:
    ((child: QueryNodeBase<string, unknown>) => string | undefined) | undefined;

  /**
   * The structural key of a node of `kind` whose class writes `body` with
   * `write`, without building the node. Each child writes `childKey(child)`,
   * or its structural key when that returns `undefined`. A template
   * invocation keys its bound tree this way from its prepared body.
   */
  static structuralPayloadKey<B>(
    kind: string,
    write: (text: QueryNodeText, body: B) => void,
    body: B,
    childKey: (child: QueryNodeBase<string, unknown>) => string | undefined,
  ): string {
    return QueryNodeBase.#structuralPayload(kind, write, body, childKey, false);
  }

  /**
   * The structural text of a node of `kind` whose class writes `body` with
   * `write`, without building the node: the text that
   * {@link structuralPayloadKey} hashes.
   */
  static structuralPayloadText<B>(
    kind: string,
    write: (text: QueryNodeText, body: B) => void,
    body: B,
    childKey: (child: QueryNodeBase<string, unknown>) => string | undefined,
  ): string {
    return QueryNodeBase.#structuralPayload(kind, write, body, childKey, true);
  }

  /** The structural text of the payload when `decode` is set, and its key otherwise. */
  static #structuralPayload<B>(
    kind: string,
    write: (text: QueryNodeText, body: B) => void,
    body: B,
    childKey: (child: QueryNodeBase<string, unknown>) => string | undefined,
    decode: boolean,
  ): string {
    const text = (QueryNodeBase.#payloadWriter ??= new QueryNodeText(
      (child) => QueryNodeBase.#payloadChildKey?.(child) ?? child.structuralKey,
    ));
    const outer = QueryNodeBase.#payloadChildKey;
    const { wrapped, refusal } = text;
    QueryNodeBase.#payloadChildKey = childKey;
    try {
      return decode ? text.decodePayload(kind, write, body) : text.hashPayload(kind, write, body);
    } finally {
      QueryNodeBase.#payloadChildKey = outer;
      text.wrapped = wrapped;
      text.refusal = refusal;
    }
  }

  /** Whether the node's class writes its key text with {@link writePayload} from its body. */
  get writesPayload(): boolean {
    return this.writeKey === QueryNodeBase.prototype.writeKey;
  }

  /** The exact key, computed on the first read, without the refusal check. */
  static #exact(node: QueryNodeBase<string, unknown>): string {
    const kept = QueryNodeBase.#exactKeyOf(node);
    if (kept !== undefined) {
      return kept;
    }
    if (node.isOwnStructure()) {
      QueryNodeBase.#structural(node);
      const exact = QueryNodeBase.#exactKeyOf(node);
      if (exact !== undefined) {
        return exact;
      }
    }
    const text = QueryNodeBase.#exactText;
    const { refusal } = text;
    text.refusal = undefined;
    try {
      const key = node.hashOwnText(text);
      // The structural key is not this key, or not known yet, so only a record holds the key.
      const keys = QueryNodeBase.#recordOf(node);
      if (text.refusal !== undefined) {
        node.#keyFlags |= REFUSED;
        keys.refusal = text.refusal;
      }
      keys.exact = key;
      return key;
    } finally {
      text.refusal = refusal;
    }
  }

  /**
   * The kind the node's key text names: its kind, unless the class keeps the
   * key of the node kind it replaced.
   */
  get keyKind(): string {
    return this.kind;
  }

  /** Writes the node's payload into its key text with its class's {@link writePayload}. */
  writeKey(text: QueryNodeText): void {
    (this.constructor as typeof QueryNodeBase).writePayload(text, this.body);
  }

  /**
   * Writes the payload of a node with `body`: by default the body, with each
   * node in it as a child reference. A class writes its payload directly
   * when that is faster, and the text must equal the default's, unless the
   * class documents that its payload leaves part of the body out.
   */
  static writePayload(text: QueryNodeText, body: unknown): void {
    text.payload(body, true);
  }

  /**
   * The level of the interning table that stores `node`: 0 for an uncached
   * node, 1 for a node of the process table, and one more for each table
   * below it.
   */
  static internedLevel(node: QueryNodeBase<string, unknown>): number {
    return (node.#keyFlags >>> LEVEL_SHIFT) & LEVEL_MASK;
  }

  /**
   * Whether a dialect may keep the AST fragment of the node's subtree on the
   * node: the node is closed, an interning table stores it, and no release
   * of that table dropped it.
   */
  get keepsAST(): boolean {
    return (
      (this.#kinds & OPEN) === 0 &&
      ((this.#keyFlags >>> LEVEL_SHIFT) & LEVEL_MASK) !== 0 &&
      QueryNodeBase.#astOf(this) !== RELEASED_AST
    );
  }

  /**
   * The statement AST of the node's subtree in the dialect of `renderer`,
   * which composes it; see `QueryRenderer.ast`.
   */
  ast(renderer: Pick<QueryRenderer, 'ast'>, options: StatementASTOptions): ComposedStatement {
    return renderer.ast(this as QueryNodeBase<string, unknown> as QueryNode, options);
  }

  /**
   * The AST fragment that `dialect` keeps on the node, or `undefined` when
   * the node keeps none.
   * @throws KeptByOtherDialectError when the node keeps a fragment of another dialect.
   */
  keptAST(dialect: SQLDialect): ASTFragment | undefined {
    return keptFragment(QueryNodeBase.#astOf(this), dialect);
  }

  /**
   * Keeps `fragment`, the AST fragment of the node's subtree in `dialect`,
   * written into the kept region of the table that stores the node. The
   * caller checked {@link keepsAST}.
   * @throws KeptByOtherDialectError when the node keeps a fragment of another dialect.
   */
  keepAST(dialect: SQLDialect, fragment: ASTFragment): void {
    const keys = QueryNodeBase.#recordOf(this);
    keptFragment(keys.ast, dialect);
    keys.ast = { dialect, fragment };
  }

  /**
   * Clears the kept AST fragment and returns it. The node keeps no fragment
   * afterwards: a release dropped it from its table, so no later release
   * would drop a fragment it kept.
   */
  dropAST(): ASTFragment | undefined {
    const keys = QueryNodeBase.#recordOf(this);
    const fragment = droppedFragment(keys.ast);
    keys.ast = RELEASED_AST;
    return fragment;
  }

  /**
   * Stamps `node` with the epoch of `mark` and passes what the node holds to
   * the mark ({@link markInterned}). Returns at once for a node that the
   * mark stamped, and for a node of a table above the marked table, which
   * holds no node of the marked table.
   */
  static markIn(node: QueryNodeBase<string, unknown>, mark: InternedMark): void {
    const flags = node.#keyFlags;
    const level = (flags >>> LEVEL_SHIFT) & LEVEL_MASK;
    if ((level !== 0 && level < mark.level) || flags >>> MARK_SHIFT === mark.epoch) {
      return;
    }
    node.#keyFlags = (flags & UNSTAMPED) | (mark.epoch << MARK_SHIFT);
    node.markInterned(mark);
  }

  /** Whether `mark` visited `node`. */
  static markedIn(node: QueryNodeBase<string, unknown>, mark: InternedMark): boolean {
    return node.#keyFlags >>> MARK_SHIFT === mark.epoch;
  }

  /**
   * Passes the query nodes, syntaxes and templates that the node holds to
   * `mark`: by default those of its body, which `InternedMark.value` reads
   * through arrays and plain objects. A class that keeps one in a field
   * outside its body overrides the method and passes that field too.
   */
  markInterned(mark: InternedMark): void {
    mark.value(this.body);
  }

  /**
   * Whether `body` holds a query node that a table of `level` may not hold:
   * an uncached node, or a node of a table below that level. The nodes are
   * `body` itself, or the nodes reached through its arrays and own object
   * properties, without entering the nodes it finds. A class whose payload
   * writes fewer nodes checks only those.
   */
  static holdsUncachedNode(body: unknown, level: number): boolean {
    if (body instanceof QueryNodeBase) {
      const held = (body.#keyFlags >>> LEVEL_SHIFT) & LEVEL_MASK;
      return held === 0 || held > level;
    }
    if (Array.isArray(body)) {
      for (let index = 0; index < body.length; index++) {
        if (QueryNodeBase.holdsUncachedNode(body[index], level)) {
          return true;
        }
      }
      return false;
    }
    if (body === null || typeof body !== 'object') {
      return false;
    }
    for (const key in body) {
      if (
        Object.hasOwn(body, key) &&
        QueryNodeBase.holdsUncachedNode((body as Record<string, unknown>)[key], level)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * A text that identifies the node with `body` among the nodes of its
   * class, for {@link internByText}, or `undefined` when the node is looked
   * up by its exact key. Two bodies have the same text only when their nodes
   * have the same exact key.
   */
  static textKey(_body: unknown): string | undefined {
    return undefined;
  }

  /**
   * The node of `NodeClass` and its `kind` with `body` that `cache` returns
   * for its exact key, which is computed from `body` before any node exists.
   * On a miss, `storage` keeps the new node with `level`, the level of the
   * table of `storage`. A node of a table only holds nodes of that table or
   * of its ancestors: a body that holds an uncached node or a node of a
   * table below `level` gets a new, uncached node before any of the body is
   * encoded. A body that holds a value without a key also gets a new,
   * uncached node.
   */
  static intern<N extends QueryNodeBase<string, unknown>, B>(
    NodeClass: QueryNodeClass<N, B>,
    kind: string,
    body: B,
    cache: QueryNodeCache,
    storage: QueryNodeCache,
    level: number,
  ): N {
    if (NodeClass.holdsUncachedNode(body, level)) {
      recordQueryCacheLookup('node', 'bypass');
      nodeAccounting?.recordLookup('intern', 'bypass');
      return QueryNodeBase.#bypass(new NodeClass(body));
    }
    const text = QueryNodeBase.#internText;
    text.wrapped = false;
    text.refusal = undefined;
    QueryNodeBase.#internLevel = level;
    const key = NodeClass.hashBody(text, kind, body);
    if (text.refusal !== undefined) {
      recordQueryCacheLookup('node', 'bypass');
      nodeAccounting?.recordLookup('intern', 'bypass');
      return QueryNodeBase.#bypass(new NodeClass(body));
    }
    const known = cache.get(key);
    if (known !== undefined) {
      recordQueryCacheLookup('node', 'hit');
      nodeAccounting?.recordLookup('intern', 'hit', known, cache);
      // The cache of a kind holds only nodes of the class of that kind.
      return known as N;
    }
    recordQueryCacheLookup('node', 'miss');
    const node = new NodeClass(body);
    const wraps = text.wrapped || !node.isOwnStructure();
    node.#keys = wraps ? new NodeKeys(key, undefined) : key;
    node.#keyFlags = (level << LEVEL_SHIFT) | (wraps ? WRAPPED : 0);
    storage.set(key, node);
    nodeAccounting?.recordLookup('intern', 'miss', node, storage);
    nodeAccounting?.recordPath(node, 'cached');
    return node;
  }

  /**
   * The node `cache` returns for the exact key of `body` when every node in
   * `body` is a node of a table of at most `level`, and otherwise a new,
   * uncached node of `NodeClass` and its `kind`, which no table stores. A
   * body that holds an uncached node or a value without a key gets a new
   * node without a lookup. A new node over an interned body keeps the key the
   * lookup computed.
   */
  static probe<N extends QueryNodeBase<string, unknown>, B>(
    NodeClass: QueryNodeClass<N, B>,
    kind: string,
    body: B,
    cache: QueryNodeCache,
    level: number,
  ): N {
    if (NodeClass.holdsUncachedNode(body, level)) {
      nodeAccounting?.recordLookup('probe', 'bypass');
      return new NodeClass(body);
    }
    const text = QueryNodeBase.#internText;
    text.wrapped = false;
    text.refusal = undefined;
    QueryNodeBase.#internLevel = level;
    const key = NodeClass.hashBody(text, kind, body);
    if (text.refusal !== undefined) {
      nodeAccounting?.recordLookup('probe', 'bypass');
      return new NodeClass(body);
    }
    const known = cache.get(key);
    if (known !== undefined) {
      nodeAccounting?.recordLookup('probe', 'hit', known, cache);
      // The cache of a kind holds only nodes of the class of that kind.
      return known as N;
    }
    nodeAccounting?.recordLookup('probe', 'miss');
    const node = new NodeClass(body);
    const wraps = text.wrapped || !node.isOwnStructure();
    node.#keys = wraps ? new NodeKeys(key, undefined) : key;
    node.#keyFlags = wraps ? WRAPPED : 0;
    return node;
  }

  /** `node`, recorded as built uncached by {@link intern}. */
  static #bypass<N extends QueryNodeBase<string, unknown>>(node: N): N {
    nodeAccounting?.recordPath(node, 'bypass');
    return node;
  }

  /**
   * The node of `NodeClass` with `body` that `cache` returns for `key`, the
   * {@link textKey} of `body`. On a miss, `storage` keeps the new node with
   * `level`, the level of the table of `storage`. The node's keys are
   * computed on the first read.
   */
  static internByText<N extends QueryNodeBase<string, unknown>, B>(
    NodeClass: QueryNodeClass<N, B>,
    body: B,
    key: string,
    cache: QueryNodeCache,
    storage: QueryNodeCache,
    level: number,
  ): N {
    const known = cache.get(key);
    if (known !== undefined) {
      recordQueryCacheLookup('node', 'hit');
      nodeAccounting?.recordLookup('text', 'hit', known, cache);
      // The cache of a kind holds only nodes of the class of that kind.
      return known as N;
    }
    recordQueryCacheLookup('node', 'miss');
    const node = QueryNodeBase.adoptInterned(new NodeClass(body), level);
    storage.set(key, node);
    nodeAccounting?.recordLookup('text', 'miss', node, storage);
    nodeAccounting?.recordPath(node, 'text');
    return node;
  }

  /**
   * Marks `node` as a node of a table of `level`, so that an interned parent
   * of that table or of a table below it may hold it. Only the cached syntax
   * builders call it, for the one leaf an interned `QuerySyntax` keeps. The
   * node's keys are computed on the first read.
   */
  static adoptInterned<N extends QueryNodeBase<string, unknown>>(node: N, level: number): N {
    node.#keyFlags |= (level << LEVEL_SHIFT) | (node.isOwnStructure() ? 0 : WRAPPED);
    nodeAccounting?.recordPath(node, 'adopted');
    return node;
  }

  /** The level of the table whose lookup {@link #internText} is writing a key for. */
  static #internLevel = 0;

  /**
   * Writes the own texts of {@link intern}: a child writes its exact key, and
   * a child that the table of {@link #internLevel} may not hold records a
   * refusal. An interned child whose key is not computed yet writes its own
   * text above the parent's in the buffer.
   */
  static get #internText(): QueryNodeText {
    return (QueryNodeBase.#internWriter ??= new QueryNodeText((child, text) => {
      const level = (child.#keyFlags >>> LEVEL_SHIFT) & LEVEL_MASK;
      if (level === 0 || level > QueryNodeBase.#internLevel) {
        text.refusal ??= 'a node that is not cached';
        return '';
      }
      const key = QueryNodeBase.#exact(child);
      const flags = child.#keyFlags;
      if ((flags & WRAPPED) !== 0) {
        text.wrapped = true;
      }
      if ((flags & REFUSED) !== 0) {
        text.refusal ??= QueryNodeBase.#refusalOf(child);
      }
      return key;
    }));
  }

  /**
   * Calls the handler for the node this node reads as in `context`, with
   * that node, `arg`, and the context it is read in (see
   * `NodeContext.visit`): an authored node reads as its expression, a
   * text leaf as its parse (parsed now when `context` has a parser and no
   * dialect read the leaf), a slot as its value, and an invocation as its
   * prepared body.
   */
  visit<N extends QueryNode, R, A>(
    this: N,
    visitor: QueryNodeVisitor<R, A, NoInfer<N>>,
    arg: A,
    context: NodeContext,
  ): R {
    // The node's kind is one of the kinds of `N`, so `visitor` has its handler.
    return context.visit(this, visitor as QueryNodeVisitor<R, A>, arg);
  }

  /** {@link accept} of `node`, for `NodeContext.visit` once it has read the node through. */
  static acceptIn<R, A>(
    node: QueryNodeBase<string, unknown>,
    visitor: QueryNodeVisitor<R, A>,
    arg: A,
    context: NodeContext,
  ): R {
    return node.accept(visitor, arg, context);
  }

  /**
   * Calls `visitor`'s handler for the kind of this node's class with the
   * node, `arg`, and the context the node is read in.
   */
  protected abstract accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R;

  /**
   * Returns child nodes in source order. A list slot in a prepared template
   * body is one child where it occupies a list. Nodes with a body-held list
   * or fixed operands return those nodes directly.
   */
  children(): readonly QueryNode[] {
    const children: QueryNode[] = [];
    this.someChild(collectChild, children);
    return children.length === 0 ? NO_CHILDREN : children;
  }

  /**
   * Tests child nodes in source order and stops when `test(child, arg)` passes.
   * This does not build a child list. A list slot in a prepared template body
   * is one child where it occupies a list.
   */
  abstract someChild<A>(test: QueryChildTest<A>, arg: A): boolean;

  /**
   * This node with `map(child, arg)` in place of each node in its body, or
   * `this` when every mapped node is the node it replaces. A changed node is
   * a node of this node's class from {@link withBody}: the cached node when
   * every node in the new body is cached. The body is walked in property order
   * through arrays and objects, without entering the nodes it finds.
   */
  mapChildren<A>(map: QueryChildMap<A>, arg: A): this {
    const body = mapNodes(this.body, map, arg);
    return body === this.body ? this : this.withBody(body as U);
  }

  /**
   * Returns this node with the mapped child in body field `key`, or returns
   * `this` when the child is unchanged. Use this method when a node has one
   * operand and a binding name, and only the operand is a child.
   */
  protected mapField<A>(key: keyof U & string, map: QueryChildMap<A>, arg: A): this {
    const child = this.body[key] as QueryNodeBase<string, unknown>;
    const mapped = QueryNodeBase.keptLeaf(child, map(child, arg));
    return mapped === child ? this : this.withBody({ ...this.body, [key]: mapped });
  }

  /**
   * `mapped`, or `child` when `child` reads as another node and `mapped` is
   * that node (see {@link readThrough}): a map that reads a parsed text leaf
   * or an authored node through and returns what it read unchanged keeps the
   * leaf or the authored node in place.
   */
  static keptLeaf<N extends QueryNodeBase<string, unknown>>(child: N, mapped: N): N {
    return mapped !== child && child.readsThrough && mapped === QueryNodeBase.readThrough(child)
      ? child
      : mapped;
  }

  /**
   * A node of this node's class with `body`: the cached node when the cached
   * builders built one with `body`, and otherwise a new node that no cache
   * stores.
   */
  protected withBody(body: U): this {
    const NodeClass = this.constructor as QueryNodeClass<this, U>;
    return probeNode === undefined ? new NodeClass(body) : probeNode(NodeClass, body);
  }

  /**
   * Reports a call of `method` on this node to node accounting while it is
   * enabled. Pass `kept` as `true` when the call returns a result that the
   * node kept from an earlier call.
   */
  protected recordCall(method: string, kept = false): void {
    nodeAccounting?.recordCall(this, method, kept);
  }

  /**
   * Parses each text leaf at or below this node in place and returns this
   * node: a leaf keeps the node the dialect reads its text to in the leaf's
   * syntax position, and walks, visitors, and reads see the leaf as that
   * node. A parse only adds parses to text leaves; every node in the tree
   * stays the same object in the same position. Explicit opaque bodies remain
   * opaque. A bare text leaf returns the node it reads as. The walk skips a
   * subtree without text or a slot by its kind bits.
   */
  parse(this: QueryExpressionNode, context: ParseContext): QueryExpressionNode;
  parse(this: QueryNode, context: ParseContext): QueryNode;
  parse(this: QueryNode, context: ParseContext): QueryNode {
    // An expression parses to an expression and any other node to a query node.
    return QueryNodeBase.#parseRoot(this, context) as QueryNode;
  }

  /** {@link parse} for a node in statement position, such as a query root or a CTE body. */
  parseStatement(this: QueryNode, context: ParseContext): QueryNode {
    // A statement parses to a query node.
    return QueryNodeBase.#parseRoot(this, context) as QueryNode;
  }

  /** {@link parse} for a node in relation position, such as a `FROM` table or a join side. */
  parseRelation(this: QueryRelationNode, context: ParseContext): QueryRelationNode {
    // A relation parses to a relation.
    return QueryNodeBase.#parseRoot(this, context) as QueryRelationNode;
  }

  /** The nodes the parses in progress have walked, for node accounting. */
  static #parseWalked = 0;
  /** The parses in progress, so that node accounting records only the outermost. */
  static #parseDepth = 0;

  /**
   * Parses the tree of `node` in place ({@link parseTree}) and returns the
   * node, or a bare text leaf's parse; node accounting records the walk.
   */
  static #parseRoot(
    node: QueryNodeBase<string, unknown>,
    context: ParseContext,
  ): QueryNodeBase<string, unknown> {
    if (nodeAccounting === null) {
      node.parseTree(context);
    } else {
      QueryNodeBase.#parseDepth++;
      try {
        node.parseTree(context);
      } finally {
        if (--QueryNodeBase.#parseDepth === 0) {
          nodeAccounting?.recordTraversal('parse', QueryNodeBase.#parseWalked);
          QueryNodeBase.#parseWalked = 0;
        }
      }
    }
    return node.parseRoot;
  }

  /**
   * The node {@link parse} returns: the node itself, which every class but
   * the text leaf keeps.
   */
  protected get parseRoot(): QueryNodeBase<string, unknown> {
    return this;
  }

  /**
   * Parses the text leaves at or below the node in place, with
   * {@link parseIn}, unless the node holds neither text nor a slot. A slot
   * is walked to, so a prepared body's parse reaches the slots whose
   * arguments it parses. The node keeps no parse.
   */
  protected parseTree(context: ParseContext): void {
    if (!this.holdsSlot && !this.holdsText) {
      return;
    }
    if (nodeAccounting !== null) {
      QueryNodeBase.#parseWalked++;
    }
    this.parseIn(context);
  }

  /**
   * Parses the text below the node in place. By default each child that
   * {@link mapChildren} maps is parsed; a class whose text parses, or whose
   * children are not all parsed, overrides it.
   */
  protected parseIn(context: ParseContext): void {
    this.mapChildren(QueryNodeBase.parseChild, context);
  }

  /** {@link parseTree} of `node`, for a class that parses some of its children. */
  protected static parseInPlace(node: QueryNode, context: ParseContext): void {
    (node as QueryNodeBase<string, unknown>).parseTree(context);
  }

  /**
   * Parses a child in place and returns it, for {@link mapChildren} and
   * {@link mapNodes}, which then build nothing.
   */
  protected static readonly parseChild: QueryChildMap<ParseContext> = (child, context) => {
    child.parseTree(context);
    return child;
  };

  /**
   * Whether the node is or holds a text leaf, also inside an invocation's
   * prepared body or arguments; read from {@link kinds}.
   */
  get holdsText(): boolean {
    return (this.#kinds & NodeKinds.text) !== 0;
  }

  /**
   * Whether the node is or holds a slot node, also inside a level context or
   * the arguments of an invocation; the slots that an invocation's template
   * declares in its prepared body are not counted. A closed node holds no
   * slot. Read from {@link kinds}.
   */
  get holdsSlot(): boolean {
    return (this.#kinds & NodeKinds.slot) !== 0;
  }

  /**
   * The placeholders the tree reads from values bound beside it, in the order
   * of their first occurrence, one per name: placeholder nodes, interval
   * placeholders, and the placeholders of text leaves whose own values do not
   * bind them. Slots read their values through the invocations around them.
   * A bound parameter is not free, since its value travels with the tree.
   */
  freePlaceholders(this: QueryNode, dialect: FreePlaceholderDialect): readonly FreePlaceholder[] {
    if (collectFreePlaceholders === undefined) {
      throw new Error('free_placeholders.ts must load before a node reads its placeholders.');
    }
    return collectFreePlaceholders(this, dialect);
  }
}

/** A node whose body holds no other node: it has no children and maps to itself. */
export abstract class QueryLeafNode<K extends string, U> extends QueryNodeBase<K, U> {
  /** The body holds no child references. */
  static override holdsUncachedNode(_body: unknown, _level: number): boolean {
    return false;
  }

  override children(): readonly QueryNode[] {
    return NO_CHILDREN;
  }

  override someChild<A>(_test: QueryChildTest<A>, _arg: A): boolean {
    return false;
  }

  override mapChildren<A>(_map: QueryChildMap<A>, _arg: A): this {
    return this;
  }

  /**
   * The body of a leaf holds no node. A leaf class whose body holds one
   * overrides the method.
   */
  override markInterned(_mark: InternedMark): void {}
}

/** Appends `child` to `children`, for {@link QueryNodeBase.children}. */
function collectChild(child: QueryNode, children: QueryNode[]): boolean {
  children.push(child);
  return false;
}

/** Whether `value` is a list slot node; `query_slot_node.ts` imports this module, so the check reads the body. */
function isListSlotNode(value: unknown): boolean {
  if (!(value instanceof QueryNodeBase) || value.kind !== 'slot') {
    return false;
  }
  const { types } = value.body as { types: unknown };
  return typeof types === 'object' && types !== null && 'list' in types;
}

/**
 * The elements that replace the list slot `slot` when a map returns `next`
 * for it: the array `next`, or the elements of the list node `next`;
 * `undefined` when `slot` is not a list slot or `next` is not a list.
 * `query_list_node.ts` imports this module, so the check reads the kind.
 */
function slotElements(slot: unknown, next: unknown): readonly unknown[] | undefined {
  if (!isListSlotNode(slot)) {
    return undefined;
  }
  if (Array.isArray(next)) {
    return next as readonly unknown[];
  }
  return next instanceof QueryNodeBase && next.kind === 'node_list'
    ? (next.body as readonly unknown[])
    : undefined;
}

/**
 * `value` with `map(node, arg)` in place of each query node it holds: `value`
 * itself when it is a node, or the nodes reached through its arrays and own
 * object properties. Copies an array or object after its first changed
 * element and returns `value` unchanged when nothing changes. When `map`
 * returns a list or a list node for a list slot in an array, the list's
 * elements replace the slot. A list node returned for a list slot in any
 * other place is replaced by its elements, since a node body holds a list as
 * an array.
 */
export function mapNodes<A>(value: unknown, map: QueryChildMap<A>, arg: A): unknown {
  if (value instanceof QueryNodeBase) {
    const next = QueryNodeBase.keptLeaf(value, map(value, arg));
    return next instanceof QueryNodeBase ? (slotElements(value, next) ?? next) : next;
  }
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    for (let index = 0; index < value.length; index++) {
      const element: unknown = value[index];
      const next = mapNodes(element, map, arg);
      if (copy === undefined) {
        if (next === element) {
          continue;
        }
        copy = value.slice(0, index);
      }
      // A map may replace a list slot with the elements of its value.
      const elements = slotElements(element, next);
      if (elements === undefined) {
        copy.push(next);
      } else {
        for (const item of elements) {
          copy.push(item);
        }
      }
    }
    return copy ?? value;
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  let copy: Record<string, unknown> | undefined;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) {
      continue;
    }
    const child: unknown = (value as Record<string, unknown>)[key];
    const next = mapNodes(child, map, arg);
    if (next !== child) {
      copy ??= { ...value };
      copy[key] = next;
    }
  }
  return copy ?? value;
}
