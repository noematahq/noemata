import { QueryObjectNode } from '../query_object_node.ts';

/** An object node whose body holds no query node, for tests of the object node base class. */
export class TestObjectNode<K extends string, U> extends QueryObjectNode<K, U> {
  override markInterned(): void {}
}
