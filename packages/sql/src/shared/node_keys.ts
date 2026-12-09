import type { KeptASTField } from './ast/kept_ast.ts';

/**
 * The keys, the refusal and the kept AST fragment of a query node. Most nodes
 * compute no key, and most keyed nodes hold one key string that is both
 * their exact and their structural key, so a node allocates a record only
 * for a refusal, a kept AST fragment, or two keys that differ or are not
 * both known (`QueryNodeBase`).
 */
export class NodeKeys {
  /** The exact key, or `undefined` until it is computed. */
  exact: string | undefined;
  /**
   * The structural key of a node that is its own structural node, or of an
   * invocation, which hashes its bound tree; `undefined` until it is computed.
   */
  structural: string | undefined;
  /** What the body holds without a key, set together with the node's `REFUSED` flag. */
  refusal: string | undefined = undefined;
  /** The AST fragment that a dialect keeps on the node; see `QueryNodeBase.keepAST`. */
  ast: KeptASTField = undefined;

  constructor(exact: string | undefined, structural: string | undefined) {
    this.exact = exact;
    this.structural = structural;
  }
}
