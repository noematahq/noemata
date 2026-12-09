import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { ExpressibleUnknown } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleUnknownSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

export type ExprDataTable = {
  '@expr/data_table': ExpressibleUnknown | unknown;
};

export const exprDataTableSchema = ts.exact<ExprDataTable>()(
  blocksDocument.def(
    'ExprDataTable',
    ts.robject({
      '@expr/data_table': ts.lazy(() => expressibleUnknownSchema) as Schema<
        ExpressibleUnknown | unknown
      >,
    }),
  ),
);
