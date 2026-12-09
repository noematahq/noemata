import type { QueryBuilder } from './query_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import type { QueryNodeText } from './query_node_text.ts';
import { QueryObjectNode } from './query_object_node.ts';

/**
 * What an {@link InternedObjectNode} is built from: its body, and the
 * builders that build the nodes the node derives from its body. The cached
 * builders pass themselves, so the derived nodes are stored in the table
 * that stores the object node.
 */
export interface InternedObjectParts<U> {
  readonly body: U;
  readonly build: QueryBuilder;
}

/** A class of {@link InternedObjectNode}s whose nodes the builders build with `build.object`. */
export interface InternedObjectClass<N extends InternedObjectNode<string, U>, U> {
  new (parts: InternedObjectParts<U>): N;
  readonly internedKind: string;
  writePayload(text: QueryNodeText, parts: InternedObjectParts<U>): void;
  hashBody(text: QueryNodeText, kind: string, parts: InternedObjectParts<U>): string;
  holdsUncachedNode(parts: InternedObjectParts<U>, level: number): boolean;
  textKey(parts: InternedObjectParts<U>): string | undefined;
}

/**
 * An object node whose content follows from its body, so that equal bodies
 * give interchangeable nodes. The cached builders intern it by the exact key
 * of its body (`build.object`): the key text writes the body with each query
 * node in it as a child reference, so a body holds only authored data and
 * query nodes of the storage table's chain. A body that holds an uncached
 * node, a node of a table below the storage, an object node, or another
 * value without a key gets a new, uncached node.
 *
 * Each concrete class declares its own {@link internedKind} and passes it as
 * the kind of its nodes.
 */
export abstract class InternedObjectNode<K extends string, U> extends QueryObjectNode<K, U> {
  /**
   * The kind of the nodes of the class, which their keys name. A class that
   * the builders intern declares it; {@link kindOf} reads only an own value.
   */
  static readonly internedKind: string = '';

  constructor(kind: K, parts: InternedObjectParts<U>) {
    super(kind, parts.body);
  }

  /** The kind that an interning table files the nodes of `NodeClass` under, or `undefined` for another class. */
  static kindOf(NodeClass: unknown): string | undefined {
    return typeof NodeClass === 'function' &&
      NodeClass.prototype instanceof InternedObjectNode &&
      Object.hasOwn(NodeClass, 'internedKind')
      ? (NodeClass as typeof InternedObjectNode).internedKind
      : undefined;
  }

  /** Writes the body, with each query node in it as a child reference. */
  static override writePayload(text: QueryNodeText, parts: InternedObjectParts<unknown>): void {
    text.payload(parts.body, true);
  }

  /** Whether the body holds a node that a table of `level` may not hold. */
  static override holdsUncachedNode(parts: InternedObjectParts<unknown>, level: number): boolean {
    return QueryNodeBase.holdsUncachedNode(parts.body, level);
  }

  /** Writes the payload of {@link writePayload} from the node's body. */
  override writeKey(text: QueryNodeText): void {
    text.payload(this.body, true);
  }
}
