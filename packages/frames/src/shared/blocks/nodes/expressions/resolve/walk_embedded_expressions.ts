import isPlainObject from 'lodash-es/isPlainObject.js';
import { isQueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { ResolveDepthExceededError } from './resolve_errors.ts';

/**
 * Maximum traversal depth. Guards against runaway nesting and
 * accidental cycles. Tuned generously — real configs rarely exceed
 * a depth of ~10.
 */
const MAX_RESOLVE_DEPTH = 64;

/** An embedded `@expr/*` expression and the structural path it was found at. */
export interface CollectedExpression {
  /** Structural path to the expression — a stable, human-readable compile key. */
  path: string;
  expression: AbstractExpression;
}

/**
 * Rebuilds a walked value, substituting `resolved[i]` for the i-th
 * collected expression (by the absolute order it was appended).
 */
export type Reconstruct = (resolved: ReadonlyArray<unknown>) => unknown;

/**
 * Walk `value`, appending every embedded `@expr/*` expression (in walk
 * order) to `expressions`, and return a reconstructor that rebuilds the
 * same shape with each expression replaced by its resolved value.
 *
 * Pure — it compiles nothing. The caller resolves `expressions` (in
 * order, however it likes) and passes the resolved values to the
 * reconstructor. Plain objects and arrays are descended element-wise;
 * an expression is a boundary (its input subtree is *not* walked, so a
 * nested `@expr/*` key inside an expression's input stays data);
 * everything else is returned verbatim.
 *
 * This is the position-blind core shared by `@expr/resolve` (which
 * resolves every embedded expression to a value) and the structured
 * query resolver (which applies it to value slots like `limit`, while
 * handling `from`/`with.cte` positions itself).
 */
export function collectEmbeddedExpressions(
  value: unknown,
  path: string,
  expressions: CollectedExpression[],
  depth = 0,
): Reconstruct {
  if (depth > MAX_RESOLVE_DEPTH) {
    throw new ResolveDepthExceededError(path, MAX_RESOLVE_DEPTH);
  }

  if (isExpression(value)) {
    const index = expressions.length;
    expressions.push({ path, expression: value });
    return (resolved) => resolved[index];
  }

  // A pre-built `QueryExpressionNode` is a value in the walk's eyes: descending
  // into it would rebuild the whole subtree on every reconstruct, defeating
  // downstream caches that key on AST identity. The node has no `@expr/*`
  // anywhere inside, so returning it verbatim is equivalent to the descent.
  if (isQueryExpressionNode(value)) {
    return () => value;
  }

  if (Array.isArray(value)) {
    const items = value.map((item, i) =>
      collectEmbeddedExpressions(item, `${path}[${i}]`, expressions, depth + 1),
    );
    return (resolved) => items.map((reconstruct) => reconstruct(resolved));
  }

  if (isPlainObject(value)) {
    const entries = Object.entries(value as Record<string, unknown>).map(
      ([key, child]) =>
        [key, collectEmbeddedExpressions(child, `${path}.${key}`, expressions, depth + 1)] as const,
    );
    return (resolved) => {
      const out: Record<string, unknown> = {};
      for (const [key, reconstruct] of entries) {
        out[key] = reconstruct(resolved);
      }
      return out;
    };
  }

  return () => value;
}
