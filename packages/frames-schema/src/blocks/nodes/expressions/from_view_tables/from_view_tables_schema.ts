import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  catalogClausesInputSchema,
  type CatalogClausesInput,
} from '../catalog/catalog_expression_input.ts';

/**
 * Lists the tables in the frame's view, including imported tables. `where`,
 * `order_by`, and `limit` select, sort, and limit the rows.
 */
export type ExprFromViewTables = { '@expr/from_view_tables': CatalogClausesInput };

export const exprFromViewTablesSchema = ts.exact<ExprFromViewTables>()(
  blocksDocument.def(
    'ExprFromViewTables',
    ts.robject({ '@expr/from_view_tables': ts.lazy(() => catalogClausesInputSchema) }),
  ),
);
