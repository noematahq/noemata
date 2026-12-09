import type { InternedHolder, InternedMark } from './interned_mark.ts';
import type { QueryListNode } from './query_list_node.ts';
import type { QueryNode } from './query_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import { QuerySlotNode } from './query_slot_node.ts';
import { structuralKeyIn, structuralTextIn } from './structural_key_in.ts';
import { NodeContext } from './node_context.ts';

/** The body fields of `N` that hold a node, or a node and `undefined`. */
type NodeField<N extends QueryNode> = {
  [K in keyof N['body']]-?: Extract<N['body'][K], QueryNode> extends never ? never : K;
}[keyof N['body']] &
  string;

/** The body fields of `N` that hold a list of nodes, or a list and `undefined`. */
type ListField<N extends QueryNode> = {
  [K in keyof N['body']]-?: NonNullable<N['body'][K]> extends readonly QueryNode[] ? K : never;
}[keyof N['body']] &
  string;

/** The node a {@link NodeField} holds. */
type FieldNode<N extends QueryNode, K extends keyof N['body']> = Extract<N['body'][K], QueryNode>;

/** The element node of a {@link ListField}. */
type ListElement<N extends QueryNode, K extends keyof N['body']> =
  NonNullable<N['body'][K]> extends readonly (infer E)[] ? Extract<E, QueryNode> : never;

/** What {@link NodeRead.someChild} passes from a node to the reads of its children. */
interface ChildWalk {
  readonly environment: NodeContext;
  readonly test: (child: NodeRead) => boolean;
}

/**
 * A node read in a template environment: `node` is what a reader sees in
 * place of a slot or an invocation, and `environment` is where the slots in
 * its body read their values. Field reads resolve those slots, so a reader
 * walks prepared bodies without building a bound tree. `node` is a slot only
 * when no entered invocation declares it.
 */
export class NodeRead<N extends QueryNode = QueryNode> implements InternedHolder {
  readonly node: N;
  readonly environment: NodeContext;

  /** Passes the node and the environment it is read in to `mark`. */
  markInterned(mark: InternedMark): void {
    mark.node(this.node);
    this.environment.markInterned(mark);
  }

  private constructor(node: N, environment: NodeContext) {
    this.node = node;
    this.environment = environment;
  }

  /**
   * The read of `node` in `environment`: a slot reads as its value, an
   * invocation as its prepared body, and a parsed text leaf as its parse,
   * until the node is none of these.
   */
  static of<M extends QueryNode>(
    node: M,
    environment: NodeContext = NodeContext.empty,
  ): NodeRead<M> {
    // Most nodes read as themselves, so only a node that reads through pays for a read.
    if (!node.readsThrough) {
      return new NodeRead(node, environment);
    }
    const read = environment.read(node);
    // A slot, an invocation, or a text leaf of `M` reads as a node of `M`.
    return new NodeRead(read.node as M, read.environment);
  }

  /**
   * `value` as a read: a read as it is, and a node read in the empty
   * environment. Readers take either while their callers move to reads.
   */
  static from<M extends QueryNode>(value: M | NodeRead<M>): NodeRead<M> {
    return value instanceof NodeRead ? value : NodeRead.of(value);
  }

  /** The node's kind. */
  get kind(): N['kind'] {
    return this.node.kind;
  }

  /** Whether the read node is of `kind`. */
  is<K extends N['kind']>(kind: K): this is NodeRead<Extract<N, { kind: K }>> {
    return this.node.kind === kind;
  }

  /**
   * The read of the expression behind native spellings: the inner node of
   * each `native` node in turn. Invocations are already read through.
   */
  view(): NodeRead {
    return this.node.kind === 'native'
      ? NodeRead.of((this.node.body as { node: QueryNode }).node, this.environment).view()
      : this;
  }

  /** Whether the read node is a slot that no entered invocation declares. */
  get unbound(): boolean {
    return QuerySlotNode.is(this.node);
  }

  /** The value of the body field `key`. */
  #bodyField(key: string): unknown {
    return (this.node.body as Readonly<Record<string, unknown>>)[key];
  }

  /**
   * Whether the body field `key` holds a value: `false` when the field is
   * absent, holds a slot bound to `undefined`, or holds an object, such as
   * `fetch`, whose fields are all such slots, as substitution leaves such a
   * field out of the bound tree.
   */
  has(key: keyof N['body'] & string): boolean {
    return this.#present(this.#bodyField(key));
  }

  #present(value: unknown): boolean {
    if (value === undefined) {
      return false;
    }
    if (QuerySlotNode.is(value)) {
      const resolved = this.environment.resolve(value);
      return resolved === undefined || resolved.value !== undefined;
    }
    if (
      value instanceof QueryNodeBase ||
      value === null ||
      typeof value !== 'object' ||
      Array.isArray(value)
    ) {
      return true;
    }
    const fields = Object.values(value);
    return fields.length === 0 || fields.some((field) => this.#present(field));
  }

  /** The node in the required field `key`, read in this environment. */
  field<K extends NodeField<N>>(key: K): NodeRead<FieldNode<N, K>> {
    const value = this.#bodyField(key) as FieldNode<N, K>;
    return NodeRead.of(value, this.environment);
  }

  /**
   * The node in the optional field `key`, read in this environment, or
   * `undefined` when the field is absent or holds a slot bound to `undefined`.
   */
  optional<K extends NodeField<N>>(key: K): NodeRead<FieldNode<N, K>> | undefined {
    return this.read(this.#bodyField(key) as FieldNode<N, K> | undefined);
  }

  /**
   * The elements of the list in field `key`, each read in its environment: a
   * list slot, as the field or as an element, contributes its value's
   * elements. An absent field reads as an empty list.
   */
  list<K extends ListField<N>>(key: K): NodeRead<ListElement<N, K>>[] {
    const value = this.#bodyField(key) as readonly ListElement<N, K>[] | undefined;
    return value === undefined ? [] : this.readList(value);
  }

  /**
   * The read of `value`, a node held in this node's body outside a direct
   * field, such as the count of a `FETCH`; `undefined` when `value` is absent
   * or a slot bound to `undefined`.
   */
  read<M extends QueryNode>(value: M | undefined): NodeRead<M> | undefined {
    const read = this.environment.readOptional(value);
    // A slot or an invocation of `M` reads as a node of `M`.
    return read === undefined ? undefined : new NodeRead(read.node as M, read.environment);
  }

  /** The reads of the list `list`, an array or a list node, held in this node's body; see {@link list}. */
  readList<M extends QueryNode>(list: readonly M[] | QueryListNode<M>): NodeRead<M>[] {
    // A slot or an invocation of `M` reads as a node of `M`.
    return this.environment
      .readList(list)
      .map((read) => new NodeRead(read.node as M, read.environment));
  }

  /**
   * The children of the read node in source order, each read in its
   * environment: a list slot contributes its value's elements, and a slot
   * bound to `undefined` contributes nothing.
   */
  children(): NodeRead[] {
    return this.readList(this.node.children());
  }

  /**
   * Whether `test` passes for one of the {@link children}. Stops at the first
   * child that passes, and builds no list of children.
   */
  someChild(test: (child: NodeRead) => boolean): boolean {
    return this.node.someChild(NodeRead.#someRead, { environment: this.environment, test });
  }

  /** Whether `test` passes for every one of the {@link children}; see {@link someChild}. */
  everyChild(test: (child: NodeRead) => boolean): boolean {
    return !this.someChild((child) => !test(child));
  }

  static #someRead(child: QueryNode, walk: ChildWalk): boolean {
    return walk.environment.some(child, NodeRead.#testRead, walk.test);
  }

  static #testRead(
    node: QueryNode,
    environment: NodeContext,
    test: (child: NodeRead) => boolean,
  ): boolean {
    return test(new NodeRead(node, environment));
  }

  /** The structural key of the read node with its slots read in this environment. */
  get structuralKey(): string {
    return structuralKeyIn(this.node, this.environment);
  }

  /** The structural text of the read node with its slots read in this environment. */
  structuralText(): string {
    return structuralTextIn(this.node, this.environment);
  }

  /**
   * The node as one that reads the same outside this environment: the node
   * itself when it holds no slot, and otherwise the node inside an invocation
   * of each entered template (see `NodeContext.wrap`). Pass this to
   * code that keeps the node or reads it without an environment.
   */
  wrapped(): N {
    // An invocation of a node of `N` stands for that node in every position that admits `N`.
    return this.environment.wrap(this.node) as N;
  }
}
