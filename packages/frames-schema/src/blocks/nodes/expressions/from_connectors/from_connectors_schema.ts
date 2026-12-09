import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  catalogExpressionInputSchema,
  type CatalogExpressionInput,
} from '../catalog/catalog_expression_input.ts';

/**
 * Resolved entries from the current workspace's connectors files, including
 * disabled entries.
 */
export type ExprFromConnectors = { '@expr/from_connectors': CatalogExpressionInput };

export const exprFromConnectorsSchema = ts.exact<ExprFromConnectors>()(
  blocksDocument.def(
    'ExprFromConnectors',
    ts.robject({ '@expr/from_connectors': ts.lazy(() => catalogExpressionInputSchema) }),
  ),
);
