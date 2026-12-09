import { isObservable } from 'rxjs';
import { isExpression, expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';

/**
 * Lift an `Expressible<T>` — or a programmatically-built `Observable`
 * — into an `Expression`, mirroring the boundary normalization that
 * `useCompiler()` applies to its input:
 *
 * - an existing `Expression` passes through untouched;
 * - a live `Observable` is injected via `@expr/raw`, preserving its
 *   identity (and `BehaviorSubject` writability);
 * - any other value is wrapped as an `@expr/literal`.
 *
 * Use this at authoring sites whose type demands an `Expression` but
 * where you only hold a primitive (or an Observable) — most notably
 * `Record<string, Expression>` context `extend` maps, whose `unknown`
 * value type collapses `Expressible<unknown>` back to `Expression`,
 * leaving no narrower type to widen to. The parameter is `unknown`
 * for the same reason: a narrower `Expressible<T>` would reject the
 * very primitives this helper exists to lift.
 *
 * This is *not* a substitute for a bare `{ '@expr/literal': x }` when
 * `x` is arbitrary runtime data that must stay opaque: `asExpression`
 * treats an expression-shaped value as an expression to evaluate,
 * whereas `@expr/literal` never compiles its input. Reach for
 * `@expr/literal` directly when wrapping data that must not be
 * interpreted.
 */
export function asExpression(value: unknown): Expression {
  if (isExpression(value)) {
    // `isExpression` narrows to the structural `AbstractExpression`;
    // the runtime check guarantees it is one of the `Expression`
    // variants, which the structural guard cannot prove.
    return value as Expression;
  }
  if (isObservable(value)) {
    return expr('@expr/raw', value);
  }
  return expr('@expr/literal', value);
}
