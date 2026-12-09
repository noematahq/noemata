import type { QueryNode } from '../query_node.ts';

/** An expression that a level reads as a row scalar of a table spec. */
export class ScalarExpression {
  /** The name of the row scalar. */
  readonly name: string;
  /** The names the expression references, in the name space of the table. */
  readonly references: ReadonlySet<string>;

  constructor(name: string, references: ReadonlySet<string>) {
    this.name = name;
    this.references = references;
  }
}

/**
 * Expressions that a level reads as row scalars of the table spec it reads,
 * wherever the level writes them, by structural key (see
 * `LevelTableReplacement.expressions`). {@link kinds} holds the node kinds of
 * the expressions' roots, so a rewrite computes the structural key of no
 * other node.
 */
export class ScalarExpressions {
  /** The collection without expressions. */
  static readonly NONE = new ScalarExpressions(new Map(), new Set());

  /** The expressions by structural key. */
  readonly byKey: ReadonlyMap<string, ScalarExpression>;
  /** The node kinds of the roots of the expressions, read through native spellings. */
  readonly kinds: ReadonlySet<QueryNode['kind']>;

  constructor(byKey: ReadonlyMap<string, ScalarExpression>, kinds: ReadonlySet<QueryNode['kind']>) {
    this.byKey = byKey;
    this.kinds = kinds;
  }

  get size(): number {
    return this.byKey.size;
  }
}
