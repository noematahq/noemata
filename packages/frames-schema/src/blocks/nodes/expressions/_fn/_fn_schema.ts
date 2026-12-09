import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import {
  operableExpressionInputSchema,
  type OperableExpressionInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { operatorInputSchema } from '../operator_input_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Callback applied to the resolved value of the inner expression.
 */
type ExprFnCallback = (value: unknown) => unknown;

/**
 * Props of `@expr/_fn` — just the callback. `from` is supplied by
 * the surrounding standalone tuple form or by `@expr/pipeline` in
 * the operator form.
 */
type ExprFnInputProps = {
  callback: ExprFnCallback;
};

// ts.raw({}) defeats strict Equal check
const exprFnInputPropsSchema: Definition<ExprFnInputProps> = blocksDocument.def(
  'ExprFnInputProps',
  // The callback cannot be expressed in JSON Schema — `@expr/_fn` is
  // programmatic-only. The validator just accepts whatever object is
  // here; the compiler does the actual shape check at runtime.
  ts.raw({}),
);

/**
 * Input for `@expr/_fn`. Standalone form: either the tuple
 * `[from, { callback }]` or the object `{ from, callback }`. Both
 * shapes are normalized to `{ from, props: { callback } }` via the
 * shared {@link operableExpressionInputSchema} machinery.
 *
 * `@expr/_fn` is a private, programmatic-only expression — the
 * callback cannot be serialized as JSON. The leading underscore in
 * the id signals that it is reserved for runtime/compiler use.
 */
export type ExprFnInput = OperableExpressionInput<ExprFnInputProps>;

const exprFnInputSchema = ts.exact<ExprFnInput>()(
  blocksDocument.def('ExprFnInput', operableExpressionInputSchema(exprFnInputPropsSchema)),
);

export type ExprFn = {
  '@expr/_fn': ExprFnInput;
};

// TODO: exclude from public JSON Schema — the callback cannot be expressed.
export const exprFnSchema = ts.exact<ExprFn>()(
  blocksDocument.def(
    'ExprFn',
    ts.robject({
      '@expr/_fn': exprFnInputSchema,
    }),
  ),
);

/**
 * Operator form of `@expr/_fn` for use inside `@expr/pipeline`. The
 * pipeline injects the upstream expression as `from`; the props are
 * just the callback to apply.
 */
export type ExprFnOperator = {
  '@expr/_fn': ExprFnInputProps | ExprFnInput;
};

export const exprFnOperatorSchema = ts.exact<ExprFnOperator>()(
  blocksDocument.def(
    'ExprFnOperator',
    ts.robject({
      '@expr/_fn': operatorInputSchema(exprFnInputPropsSchema, exprFnInputSchema),
    }),
  ),
);
