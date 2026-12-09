import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  catalogExpressionInputSchema,
  type CatalogExpressionInput,
} from '../catalog/catalog_expression_input.ts';

/**
 * Resolved entries from the current workspace's resources files, including
 * disabled entries.
 */
export type ExprFromResources = { '@expr/from_resources': CatalogExpressionInput };

export const exprFromResourcesSchema = ts.exact<ExprFromResources>()(
  blocksDocument.def(
    'ExprFromResources',
    ts.robject({ '@expr/from_resources': ts.lazy(() => catalogExpressionInputSchema) }),
  ),
);
