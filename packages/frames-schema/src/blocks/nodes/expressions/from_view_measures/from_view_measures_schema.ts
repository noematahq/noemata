import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  catalogClausesInputSchema,
  type CatalogClausesInput,
} from '../catalog/catalog_expression_input.ts';

/**
 * Lists the measures in the frame's view, including measures from imported
 * tables. `where`, `order_by`, and `limit` select, sort, and limit the rows.
 */
export type ExprFromViewMeasures = { '@expr/from_view_measures': CatalogClausesInput };

export const exprFromViewMeasuresSchema = ts.exact<ExprFromViewMeasures>()(
  blocksDocument.def(
    'ExprFromViewMeasures',
    ts.robject({ '@expr/from_view_measures': ts.lazy(() => catalogClausesInputSchema) }),
  ),
);
