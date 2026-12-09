import { ts, type Definition, type Schema } from '@noemata/tinyschema';
import { assertPolymorphicValuePositions } from './expression_output.ts';
import { exprCaseInputSchema } from './case/case_schema.ts';
import { exprContextValueSchema } from './context/context_schema.ts';
import { exprLiteralInputSchema } from './literal/literal_schema.ts';
import { exprLocalStateInputSchema } from './local_state/local_state_schema.ts';
import { exprResolveInputSchema } from './resolve/resolve_schema.ts';
import { exprStateInputSchema } from './state/state_schema.ts';
import { exprUrlStateInputSchema } from './url_state/url_state_schema.ts';
import { exprWorkflowStateInputSchema } from './workflow_state/workflow_state_schema.ts';

/**
 * The value positions of every polymorphic expression, as one generic
 * parameterized by the slot it sits in. Each entry calls the owning
 * expression's own input factory — the same factory its shared
 * `Expr<Kind>Input` definition is built from — so a slot instantiation and the
 * unconstrained definition are the same schema with different bindings, and a
 * change to an expression's input shape reaches both or neither.
 *
 * Three slots, because a value position needs one of three things:
 *
 * - `Value` — a bare `T`. An `@expr/literal` payload and an `@expr/state`
 *   primitive shorthand *are* the output; they never hold a nested expression.
 * - `Expressible` — the whole `Expressible<T>`, i.e. the recursion point. An
 *   `@expr/case` branch or a `defaults` may be another expression.
 * - `Values` — this definition, for `@expr/context`'s inlined form (see below).
 *
 * Built on first use rather than at module load: the input factories reach the
 * expression graph, which is still initialising while a slot is being declared
 * (see `expressions/index.ts`).
 */
function buildExpressionValuesGeneric() {
  return ts.generic(
    'ExpressionValues',
    {
      Value: ts.any(),
      Expressible: ts.any(),
      Values: ts.any(),
    },
    (slots) => {
      const properties: Record<string, Schema> = {
        '@expr/literal': exprLiteralInputSchema(slots.Value),
        '@expr/resolve': exprResolveInputSchema(slots.Expressible),
        '@expr/case': exprCaseInputSchema(slots.Expressible),
        '@expr/state': exprStateInputSchema(slots.Value, slots.Expressible),
        '@expr/local_state': exprLocalStateInputSchema(slots.Expressible),
        '@expr/url_state': exprUrlStateInputSchema(slots.Expressible),
        '@expr/workflow_state': exprWorkflowStateInputSchema(slots.Expressible),
        // A context wrapper resolves to whatever it wraps, so the slot applies
        // to the wrapper object itself: `expression` carries it, and re-entering
        // this same bag carries it into the alternative inlined form, where the
        // wrapped expression is an `@expr/*` key sitting next to `extend`.
        '@expr/context': ts.allOf([exprContextValueSchema(slots.Expressible), slots.Values]),
      };
      assertPolymorphicValuePositions(Object.keys(properties));
      return ts.object(properties);
    },
  );
}

let generic: ReturnType<typeof buildExpressionValuesGeneric> | undefined;

/**
 * Instantiate {@link buildExpressionValuesGeneric} for one slot, as a definition of
 * its own.
 *
 * A definition rather than an inline schema because `@expr/context` re-enters
 * it: the recursion has to serialize as a `$ref` cycle, which only a named
 * `$defs` entry can be.
 *
 * @param define names the instantiation in the owning document.
 * @param value the bare `T`.
 * @param expressible the slot's own `Expressible<T>` definition.
 */
export function expressionValuesDefinition(
  define: (schema: Schema) => Definition<unknown>,
  value: Schema,
  expressible: Schema,
): Definition<unknown> {
  generic ??= buildExpressionValuesGeneric();
  const self = ts.lazy((): Schema => values);
  const values = define(
    generic({
      Value: value,
      Expressible: expressible,
      Values: self,
    }),
  );
  return values;
}
