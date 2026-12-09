import type { InternedMark } from './interned_mark.ts';
import type { QueryNode } from './query_node.ts';
import type { NodeContext } from './node_context.ts';
import { QueryNodeBase, type QueryChildTest } from './query_node_base.ts';
import { childList, someOf } from './query_node_children.ts';
import type { QueryNodeText } from './query_node_text.ts';
import type { QueryNodeVisitor } from './query_node_visitor.ts';

/**
 * A node whose body lists nodes of one family in source order, such as the
 * grouping elements of a `GROUP BY` clause. Walks see the elements as the
 * node's children, in order.
 */
export abstract class QueryNodeListBase<
  K extends string,
  T extends QueryNode,
  U extends readonly T[] = readonly T[],
> extends QueryNodeBase<K, U> {
  /** The listed nodes, or the list slot in their place. */
  get elements(): readonly T[] {
    return this.body;
  }

  override children(): readonly QueryNode[] {
    return childList(this.body);
  }

  someChild<A>(test: QueryChildTest<A>, arg: A): boolean {
    return someOf(this.body, test, arg);
  }
}

/**
 * A list of nodes of one family, such as select items, sorts, expressions, or
 * grouping elements. A list slot of a template accepts a list node wherever
 * it accepts an array, and reads, substitution, and rendering read the list
 * as its elements in order.
 *
 * The keys fold the keys of the elements in order. The key of the empty list
 * is the MurmurHash3 key of `{"node_list":[]}`, and appending the element `e`
 * to a list with key `k` gives the key of
 * `{"node_list":["k",{"\u0000":"<key of e>"}]}`. The exact key folds the exact
 * keys of the elements, and the structural key their structural keys, so the
 * structural key is the exact key unless an element is or holds a native,
 * authored, or invocation node. {@link concat} continues the fold from the
 * keys of the list it extends, so its keys hash only the appended elements,
 * and two lists of the same elements have the same keys however they were
 * built.
 */
export class QueryListNode<T extends QueryNode = QueryNode> extends QueryNodeListBase<
  'node_list',
  T
> {
  /**
   * The list that {@link concat} extended, whose elements start this list's
   * body; `null` for a list built from its elements.
   */
  #prefix: QueryListNode<T> | null = null;

  constructor(body: readonly T[]) {
    super('node_list', body);
  }

  /** Passes the elements and the list that {@link concat} extended to `mark`. */
  override markInterned(mark: InternedMark): void {
    mark.value(this.body);
    if (this.#prefix !== null) {
      mark.node(this.#prefix);
    }
  }

  protected accept<R, A>(visitor: QueryNodeVisitor<R, A>, arg: A, context: NodeContext): R {
    return visitor.node_list(this, arg, context);
  }

  /** The number of elements. */
  get length(): number {
    return this.body.length;
  }

  /**
   * This list followed by `items` in order: each node, and the elements of
   * each list node. Returns `this` when `items` append no element. The new
   * list is not cached.
   */
  concat(...items: readonly (T | QueryListNode<T>)[]): QueryListNode<T> {
    let body: T[] | undefined;
    for (const item of items) {
      if (item instanceof QueryListNode) {
        // A list node of `items` lists nodes of `T`.
        for (const element of (item as QueryListNode<T>).body) {
          (body ??= this.body.slice()).push(element);
        }
      } else {
        (body ??= this.body.slice()).push(item);
      }
    }
    if (body === undefined) {
      return this;
    }
    const list = new QueryListNode(body);
    list.#prefix = this;
    return list;
  }

  /** The key is a fold over the elements; see {@link QueryListNode}. */
  override get writesPayload(): boolean {
    return false;
  }

  protected override hashOwnText(text: QueryNodeText): string {
    return QueryListNode.#foldTo(this, text, this.body.length);
  }

  /** The text of the last fold step, or `{"node_list":[]}` for the empty list. */
  protected override decodeOwnText(text: QueryNodeText): string {
    const last = this.body.length - 1;
    if (last < 0) {
      return text.emptyListText(this.keyKind);
    }
    return text.foldText(this.keyKind, QueryListNode.#foldTo(this, text, last), this.body[last]!);
  }

  static override hashBody(text: QueryNodeText, kind: string, body: readonly QueryNode[]): string {
    let key = text.emptyListKey(kind);
    for (let index = 0; index < body.length; index++) {
      key = text.foldKey(kind, key, body[index]!);
    }
    return key;
  }

  /**
   * The key of the first `end` elements of `list` with each element writing
   * the key that `text` chooses: continued from the key of {@link #prefix} when it
   * lists at most `end` elements, and folded from the empty list otherwise.
   */
  static #foldTo(list: QueryListNode, text: QueryNodeText, end: number): string {
    const { body, keyKind } = list;
    const prefix = list.#prefix;
    let key: string;
    let index: number;
    if (prefix !== null && prefix.body.length <= end) {
      QueryListNode.#keyPrefixes(prefix, text);
      key = text.keyOf(prefix);
      index = prefix.body.length;
    } else {
      key = text.emptyListKey(keyKind);
      index = 0;
    }
    for (; index < end; index++) {
      key = text.foldKey(keyKind, key, body[index]!);
    }
    return key;
  }

  /**
   * Computes the keys that `text` writes for the lists `list` extends,
   * from the innermost one out, so keying a long chain of concatenations
   * does not recurse once for each list.
   */
  static #keyPrefixes(list: QueryListNode, text: QueryNodeText): void {
    let chain: QueryListNode[] | undefined;
    for (
      let prefix = list.#prefix;
      prefix !== null && !prefix.keepsKeyFor(text);
      prefix = prefix.#prefix
    ) {
      (chain ??= []).push(prefix);
    }
    if (chain === undefined) {
      return;
    }
    for (let index = chain.length - 1; index >= 0; index--) {
      text.keyOf(chain[index]!);
    }
  }

  static is(value: unknown): value is QueryListNode {
    return value instanceof QueryListNode;
  }

  /**
   * The elements of a list value: an array, or the body of a list node;
   * `undefined` for any other value.
   */
  static elementsOf(value: unknown): readonly QueryNode[] | undefined {
    if (Array.isArray(value)) {
      return value as readonly QueryNode[];
    }
    return value instanceof QueryListNode ? value.body : undefined;
  }
}
