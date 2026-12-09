import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import {
  operableExpressionInputSchema,
  type OperableExpressionInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { operatorInputSchema } from '../operator_input_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Props of `@expr/json_parse` — none. The `json` codec is fixed, so
 * the operator is purely a function of its source value; there is
 * nothing to configure. `from` is supplied by the standalone tuple
 * form or, in operator position (`@expr/map`, `@expr/pipeline`), by
 * the surrounding harness.
 */
type ExprJsonParseInputProps = Record<never, never>;

// `ts.raw({})` accepts the empty props object without tripping the
// strict-`Equal` check that `ts.object({})` would (same escape hatch
// `@expr/_fn` uses). The explicit `Definition` type keeps the props
// type pinned despite the raw schema.
const exprJsonParseInputPropsSchema: Definition<ExprJsonParseInputProps> = blocksDocument.def(
  'ExprJsonParseInputProps',
  ts.raw({}),
);

export type ExprJsonParseInput = OperableExpressionInput<ExprJsonParseInputProps>;

const exprJsonParseInputSchema = ts.exact<ExprJsonParseInput>()(
  blocksDocument.def(
    'ExprJsonParseInput',
    operableExpressionInputSchema(exprJsonParseInputPropsSchema),
  ),
);

export type ExprJsonParse = {
  '@expr/json_parse': ExprJsonParseInput;
};

export const exprJsonParseSchema = ts.exact<ExprJsonParse>()(
  blocksDocument.def(
    'ExprJsonParse',
    ts.robject({
      '@expr/json_parse': exprJsonParseInputSchema,
    }),
  ),
);

export type ExprJsonParseOperator = {
  '@expr/json_parse': ExprJsonParseInputProps | ExprJsonParseInput;
};

export const exprJsonParseOperatorSchema: Definition<ExprJsonParseOperator> =
  ts.exact<ExprJsonParseOperator>()(
    blocksDocument.def(
      'ExprJsonParseOperator',
      ts.robject({
        '@expr/json_parse': operatorInputSchema(
          exprJsonParseInputPropsSchema,
          exprJsonParseInputSchema,
        ),
      }),
    ),
  );
