import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import {
  operableExpressionInputSchema,
  type OperableExpressionInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { operatorInputSchema } from '../operator_input_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { CELExpressionText } from '../cel/cel_schema.ts';
import { celExpressionTextSchema } from '../cel/cel_schema.ts';
import type { ExpressionOperator } from '../index.ts';
import { expressionOperatorSchema } from '../index.ts';

/**
 * Entries for `@expr/merge_map`. Each value is either a CEL expression or an
 * expression operator over the source table — the same per-row vocabulary as
 * `@expr/derive` columns — and must yield a `Column`.
 */
type ExprMergeMapEntryRecord = Record<string, ExpressionOperator | CELExpressionText>;

const exprMergeMapEntryRecordSchema = ts.exact<ExprMergeMapEntryRecord>()(
  blocksDocument.def(
    'ExprMergeMapEntryRecord',
    ts.object(
      {},
      {
        additionalProperties: ts.oneOf([
          celExpressionTextSchema,
          ts.lazy(() => expressionOperatorSchema),
        ]),
      },
    ),
  ),
);

/**
 * Input for `@expr/merge_map`: layer `entries` over the map column named by
 * `into`, producing a `Map(String, String)` column of that name.
 *
 * The column need not exist — absent one, the entries are the whole map — so
 * a chain of steps builds a map up, each layering its own entries over what
 * came before. An entry that evaluates to null removes its key rather than
 * deferring to the value underneath.
 */
interface ExprMergeMapInputProps {
  into: string;
  entries: ExprMergeMapEntryRecord;
}

const exprMergeMapInputPropsSchema = ts.exact<ExprMergeMapInputProps>()(
  blocksDocument.def(
    'ExprMergeMapInputProps',
    ts.robject({ into: ts.string(), entries: exprMergeMapEntryRecordSchema }),
  ),
);

export type ExprMergeMapInput = OperableExpressionInput<ExprMergeMapInputProps>;

const exprMergeMapInputSchema = ts.exact<ExprMergeMapInput>()(
  blocksDocument.def(
    'ExprMergeMapInput',
    operableExpressionInputSchema(exprMergeMapInputPropsSchema),
  ),
);

export type ExprMergeMap = {
  '@expr/merge_map': ExprMergeMapInput;
};

export const exprMergeMapSchema = ts.exact<ExprMergeMap>()(
  blocksDocument.def('ExprMergeMap', ts.robject({ '@expr/merge_map': exprMergeMapInputSchema })),
);

export type ExprMergeMapOperator = {
  '@expr/merge_map': ExprMergeMapInputProps | ExprMergeMapInput;
};

export const exprMergeMapOperatorSchema: Definition<ExprMergeMapOperator> =
  ts.exact<ExprMergeMapOperator>()(
    blocksDocument.def(
      'ExprMergeMapOperator',
      ts.robject({
        '@expr/merge_map': operatorInputSchema(
          exprMergeMapInputPropsSchema,
          exprMergeMapInputSchema,
        ),
      }),
    ),
  );
