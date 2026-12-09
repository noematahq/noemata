import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { operatorInputSchema } from '../operator_input_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  expressionOperatorSchema,
  expressionSchema,
  type Expression,
  type ExpressionOperator,
} from '../index.ts';

/**
 * Column entries for `@expr/map`. Each value is an
 * {@link ExpressionOperator} applied to the **existing, same-named
 * column** — not the whole source table. `@expr/map` injects that
 * column as the operator's `from`, so a cell-map operator like
 * `@expr/json_parse` needs no column reference of its own. The
 * operator must return a {@link import('@noemata/table/column.ts').Column},
 * which replaces the original in place (keeping its schema position).
 *
 * Contrast with `@expr/derive`, whose entries see the whole table and
 * add new columns. `@expr/map` is the in-place, per-column sibling.
 */
type ExprMapColumnRecord = Record<string, ExpressionOperator>;

const exprMapColumnRecordSchema = ts.exact<ExprMapColumnRecord>()(
  blocksDocument.def(
    'ExprMapColumnRecord',
    ts.object(
      {},
      {
        additionalProperties: ts.lazy(() => expressionOperatorSchema),
      },
    ),
  ),
);

interface ExprMapProps {
  as: ExprMapColumnRecord;
}

const exprMapPropsSchema = ts.exact<ExprMapProps>()(
  blocksDocument.def(
    'ExprMapProps',
    ts.robject({ as: exprMapColumnRecordSchema }, { additionalProperties: false }),
  ),
);

export type ExprMapInput = [Expression, ExprMapProps] | ({ from: Expression } & ExprMapProps);

const exprMapInputSchema = ts.exact<ExprMapInput>()(
  blocksDocument.def(
    'ExprMapInput',
    ts.oneOf([
      ts.tuple([ts.lazy(() => expressionSchema), exprMapPropsSchema]),
      ts.robject(
        {
          from: ts.lazy(() => expressionSchema),
          as: exprMapColumnRecordSchema,
        },
        { additionalProperties: false },
      ),
    ]),
  ),
);

export type ExprMap = {
  '@expr/map': ExprMapInput;
};

export const exprMapSchema = ts.exact<ExprMap>()(
  blocksDocument.def(
    'ExprMap',
    ts.robject({
      '@expr/map': exprMapInputSchema,
    }),
  ),
);

export type ExprMapOperator = {
  '@expr/map': ExprMapProps | ExprMapInput;
};

// recursive via expressionOperatorSchema
export const exprMapOperatorSchema: Definition<ExprMapOperator> = ts.exact<ExprMapOperator>()(
  blocksDocument.def(
    'ExprMapOperator',
    ts.robject({
      '@expr/map': operatorInputSchema(exprMapPropsSchema, exprMapInputSchema),
    }),
  ),
);
