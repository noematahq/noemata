import type { Definition, Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { ExpressibleValue } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Input for `@expr/resolve`. Any value: primitives, arrays, plain
 * objects, or `@expr/*` expressions at any depth. The compiler walks
 * the structure and substitutes evaluated expressions in place,
 * preserving the surrounding shape.
 *
 * Plain objects whose single key starts with `@expr/` are treated as
 * expressions, not as data — there is no escape hatch. Authors who
 * need to embed literal `@expr/*` keys as data should wrap them in
 * `@expr/literal`.
 *
 * @example
 * ```json
 * {
 *   "@expr/resolve": {
 *     "title": "Dashboard",
 *     "user": { "@expr/get_context": "userName" },
 *     "tags": ["static", { "@expr/get_context": "currentTag" }]
 *   }
 * }
 * ```
 */
export type ExprResolveInput<T = unknown> = ExpressibleValue<T>;

/**
 * The payload comes back out with nested expressions substituted in place, so
 * it resolves to whatever the position holding it accepts — `payload` is the
 * slot. Only the top level is pinned: an expression nested *inside* a structure
 * is checked against the slot rather than against that position's own type,
 * which is right for the scalar slots that narrow and vacuous for the
 * unconstrained ones that do not.
 */
export function exprResolveInputSchema(payload: Schema): Schema<ExprResolveInput> {
  return payload;
}

export type ExprResolve<T = unknown> = {
  '@expr/resolve': ExprResolveInput<T>;
};

export const exprResolveSchema: Definition<ExprResolve> = blocksDocument.def(
  'ExprResolve',
  ts.robject({
    '@expr/resolve': ts.lazy(() => exprResolveInputSchema(ts.any())),
  }),
);
