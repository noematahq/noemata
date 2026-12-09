import type { DataType } from '@uwdata/flechette';
import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import {
  operableExpressionInputSchema,
  type OperableExpressionInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { operatorInputSchema } from '../operator_input_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * The per-row callback of `@expr/_derive`: one input row (the table's
 * columns by name) and its index in, the values of the declared output
 * columns out, keyed by column name. A missing key is a `null` cell.
 */
type ExprDeriveFnRow = (row: Record<string, unknown>, index: number) => Record<string, unknown>;

/**
 * Props of `@expr/_derive`: the output columns with their Arrow types, and
 * the callback that computes them. `from` is supplied by the surrounding
 * standalone form or by `@expr/pipeline` in the operator form.
 */
export type ExprDeriveFnInputProps = {
  /** The columns the callback appends, each with the Arrow type its cells are built as. */
  columns: Record<string, DataType>;
  row: ExprDeriveFnRow;
};

const exprDeriveFnInputPropsSchema: Definition<ExprDeriveFnInputProps> = blocksDocument.def(
  'ExprDeriveFnInputProps',
  // Neither the callback nor an Arrow `DataType` has a JSON Schema form;
  // `@expr/_derive` is programmatic-only, and the compiler checks the shape.
  ts.raw({}),
);

/**
 * Input for `@expr/_derive`: the tuple `[from, { columns, row }]`, the
 * object `{ from, columns, row }`, or the operator form inside a pipeline.
 * Programmatic-only, like `@expr/_fn`: the callback and the Arrow types
 * cannot be written in a document.
 */
export type ExprDeriveFnInput = OperableExpressionInput<ExprDeriveFnInputProps>;

const exprDeriveFnInputSchema = ts.exact<ExprDeriveFnInput>()(
  blocksDocument.def(
    'ExprDeriveFnInput',
    operableExpressionInputSchema(exprDeriveFnInputPropsSchema),
  ),
);

export type ExprDeriveFn = {
  '@expr/_derive': ExprDeriveFnInput;
};

export const exprDeriveFnSchema = ts.exact<ExprDeriveFn>()(
  blocksDocument.def(
    'ExprDeriveFn',
    ts.robject({
      '@expr/_derive': exprDeriveFnInputSchema,
    }),
  ),
);

/** Operator form of `@expr/_derive` for use inside `@expr/pipeline`. */
export type ExprDeriveFnOperator = {
  '@expr/_derive': ExprDeriveFnInputProps | ExprDeriveFnInput;
};

export const exprDeriveFnOperatorSchema = ts.exact<ExprDeriveFnOperator>()(
  blocksDocument.def(
    'ExprDeriveFnOperator',
    ts.robject({
      '@expr/_derive': operatorInputSchema(exprDeriveFnInputPropsSchema, exprDeriveFnInputSchema),
    }),
  ),
);
