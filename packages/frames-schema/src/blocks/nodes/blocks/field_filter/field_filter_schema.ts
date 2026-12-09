import { queryColumnIdentifierTextSchema } from '@noemata/sql/query_fragment.ts';
import { ts } from '@noemata/tinyschema';
import {
  queryTableExpressionTextSchema,
  type QueryTableExpressionText,
} from '@noemata/sql/structured_query.ts';
import {
  expressibleStringSchema,
  type ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressionSchema, type Expression } from '../../expressions/index.ts';

export type BlockFieldFilterInput = {
  placeholder: ExpressibleString;
  field: string;
  /**
   * View table the predicate applies to. Scope this to the table that defines
   * `field` so a multi-table view doesn't inject the column into a query whose
   * table lacks it. Omitted → applies to every table.
   */
  table?: QueryTableExpressionText;
  selected?: Expression;
};

const blockFieldFilterInputSchema = ts.exact<BlockFieldFilterInput>()(
  blocksDocument.def(
    'BlockFieldFilterInput',
    ts.object(
      {
        placeholder: expressibleStringSchema,
        field: queryColumnIdentifierTextSchema,
        table: ts.lazy(() => queryTableExpressionTextSchema),
        selected: ts.lazy(() => expressionSchema),
      },
      { additionalProperties: false, required: ['placeholder', 'field'] },
    ),
  ),
);

export type BlockFieldFilter = {
  '@block/field_filter': BlockFieldFilterInput;
};

export const blockFieldFilterSchema = ts.exact<BlockFieldFilter>()(
  blocksDocument.def(
    'BlockFieldFilter',
    ts.robject({
      '@block/field_filter': blockFieldFilterInputSchema,
    }),
  ),
);
