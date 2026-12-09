import type { InternedMark } from './interned_mark.ts';
import type { QueryNode } from './query_node.ts';
import { NO_CHILDREN, QueryNodeBase } from './query_node_base.ts';
import { QueryNodeKeyError } from './query_node_key_error.ts';
import { writeValueKeyString } from './query_node_key.ts';
import type { QueryNodeText } from './query_node_text.ts';

/**
 * A node outside the query grammar that its owner constructs once, such as a
 * view, a view instance, or a view invocation. It keeps facts like any node.
 * Query walks do not reach it. Its exact key hashes its kind and the
 * `valueKey` of its {@link keyContent}; it has no structural key.
 */
export abstract class QueryObjectNode<K extends string, U> extends QueryNodeBase<K, U> {
  /**
   * Passes each value of the node that holds a query node, a syntax or a
   * template to `mark`: the fields of its body and its kept values. Every
   * class states its own, because a body may hold runtime objects and
   * authored data that the mark does not enter.
   */
  abstract override markInterned(mark: InternedMark): void;

  /** Query walks do not enter object nodes. */
  override children(): readonly QueryNode[] {
    return NO_CHILDREN;
  }

  /** Query walks do not enter object nodes. */
  someChild(): boolean {
    return false;
  }

  /** An object node's owner constructs it once with content fixed for its lifetime, so it is closed. */
  static override closedBody(_body: unknown): boolean {
    return true;
  }

  /** The body is the owner's data, which may hold runtime objects such as a dialect, so it is not walked. */
  static override bodyKinds(_body: unknown): number {
    return 0;
  }

  /** An object node has no kind of the query grammar, so `visit` does not accept it. */
  protected accept<R>(): R {
    throw new TypeError(
      `An object node of kind ${JSON.stringify(this.kind)} has no visitor handler.`,
    );
  }

  override get isObjectNode(): boolean {
    return true;
  }

  override writeKey(text: QueryNodeText): void {
    writeValueKeyString(text, this.keyContent());
  }

  override get structuralKey(): string {
    throw new QueryNodeKeyError(
      `An object node of kind ${JSON.stringify(this.kind)} has no structural key.`,
    );
  }

  /**
   * The value that determines the node's key. A class whose nodes are keyed
   * returns its content, such as its body. By default a node has no key, so
   * a node that only holds cached values never shares a key with another.
   */
  protected keyContent(): unknown {
    throw new QueryNodeKeyError(`An object node of kind ${JSON.stringify(this.kind)} has no key.`);
  }

  static is(value: unknown): value is QueryObjectNode<string, unknown> {
    return value instanceof QueryObjectNode;
  }
}
