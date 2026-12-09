import { ts } from '@noemata/tinyschema';
import type { ExpressibleUnknown } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleUnknownSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

export type ExprScalar = {
  '@expr/scalar': ExpressibleUnknown;
};

export const exprScalarSchema = ts.exact<ExprScalar>()(
  blocksDocument.def(
    'ExprScalar',
    ts.robject({
      '@expr/scalar': ts.lazy(() => expressibleUnknownSchema),
    }),
  ),
);
