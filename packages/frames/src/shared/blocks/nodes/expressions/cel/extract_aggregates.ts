import type { ASTNode } from '@marcbachmann/cel-js';
import type { Aggregator } from '@noemata/table/ops/aggregator.ts';
import { resolveAggregator } from './aggregates.ts';
import { asIdentifier, rewriteChildren } from './ast_rewrite.ts';
import { compileNode, type CompiledNode } from './compile_node.ts';

/**
 * One aggregate lifted out of a CEL expression by
 * {@link extractAggregates}.
 *
 * A global aggregate's value is constant across the column, so it is
 * folded once before the per-row loop and bound into the row context
 * under {@link id}; the rewritten expression then references it as an
 * ordinary identifier, leaving the per-row hot path (`compile_node.ts`)
 * untouched.
 */
export interface AggregateBinding {
  /** Synthetic context id the rewritten AST references (e.g. `__agg_0`). */
  readonly id: string;
  /** Aggregate function name as written (e.g. `mean`). */
  readonly name: string;
  /** The aggregator that folds the argument column to a scalar. */
  readonly aggregator: Aggregator;
  /** Per-row closure producing the argument value to fold. */
  readonly arg: CompiledNode;
}

export interface ExtractedAggregates {
  /**
   * The expression AST with every aggregate call replaced by a synthetic
   * identifier node. Safe to hand to {@link compileNode} — the per-row
   * compiler sees only ordinary ids.
   */
  readonly ast: ASTNode;
  /** The lifted aggregates, in first-appearance order. */
  readonly bindings: readonly AggregateBinding[];
}

const SYNTHETIC_PREFIX = '__agg_';

/**
 * Lift aggregate calls (`mean(expr)`, …) out of a CEL AST.
 *
 * Each aggregate call node is replaced by a synthetic identifier and
 * recorded as an {@link AggregateBinding} whose `arg` closure (compiled
 * from the aggregate's argument via the unchanged {@link compileNode}) is
 * folded once per evaluation. The original AST is left intact for the
 * type resolver and validator; only this rewritten copy carries the
 * synthetic ids.
 *
 * `reserved` is the set of identifiers the user actually referenced
 * (`compiled.identifiers`). Synthetic ids are minted to avoid it, so a
 * column or context variable named like `__agg_0` can't shadow — or be
 * shadowed by — a folded aggregate when they share the row context.
 *
 * Assumes validation has already run — `validateCELFunctions` checked
 * arity (so a registered aggregate has exactly one argument) and
 * `validateCELAggregates` rejected nesting — so the argument compiles
 * straight through the per-row path.
 */
export function extractAggregates(
  ast: ASTNode,
  reserved: ReadonlySet<string>,
): ExtractedAggregates {
  const bindings: AggregateBinding[] = [];

  // Mint a synthetic id distinct from every user identifier. Base ids
  // (`__agg_0`, `__agg_1`, …) are unique per binding; the salt loop only
  // engages if the user referenced that exact name.
  function mintId(): string {
    let id = `${SYNTHETIC_PREFIX}${bindings.length}`;
    for (let salt = 0; reserved.has(id); salt += 1) {
      id = `${SYNTHETIC_PREFIX}${bindings.length}_${salt}`;
    }
    return id;
  }

  function rewrite(node: ASTNode): ASTNode {
    if (node.op === 'call') {
      const [name, args] = node.args;
      const aggregator = resolveAggregator(name);
      if (aggregator) {
        const id = mintId();
        bindings.push({ id, name, aggregator, arg: compileNode(args[0]) });
        return asIdentifier(node, id);
      }
    }
    return rewriteChildren(node, rewrite);
  }

  return { ast: rewrite(ast), bindings };
}
