import { ts, type Definition, type JSONSchemaType, type Schema } from '@noemata/tinyschema';
import type { ExpressibleValue } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Input for `@expr/state`. Progressive schema:
 *
 * - Primitive shorthand (`string | number | boolean`) → used as default value
 * - Object form → `{ defaults, schema? }`, where `defaults` may itself be an
 *   expression (resolved once on init) and the optional `schema` validates it.
 */
export type ExprStateInput<T = unknown> =
  | ((string | number | boolean) & T)
  | {
      defaults: ExpressibleValue<T>;
      schema?: JSONSchemaType;
    };

/**
 * State reads back what it defaults to, so both forms carry the position's
 * type: the object form's `defaults` is the slot (it may itself be an
 * expression), while the primitive shorthand *is* the default and so must be a
 * bare `value`. Which form applies is decided by `type`, not by `oneOf`, so a
 * narrowed `value` that happens to admit objects can't make the two ambiguous.
 */
export function exprStateInputSchema(value: Schema, defaults: Schema): Schema<ExprStateInput> {
  return ts.ifThenElse(
    ts.raw<unknown>({ type: 'object', properties: {} }),
    ts.object(
      { defaults, schema: ts.any() },
      { required: ['defaults'], additionalProperties: false },
    ),
    ts.allOf([ts.oneOf([ts.string(), ts.number(), ts.boolean()]), value]),
  );
}

export type ExprState<T = unknown> = {
  '@expr/state': ExprStateInput<T>;
};

export const exprStateSchema: Definition<ExprState> = blocksDocument.def(
  'ExprState',
  ts.robject({
    '@expr/state': blocksDocument.def(
      'ExprStateInput',
      ts.lazy(() => exprStateInputSchema(ts.any(), ts.any())),
    ),
  }),
);
