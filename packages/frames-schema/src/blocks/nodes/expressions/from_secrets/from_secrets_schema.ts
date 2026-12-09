import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  catalogExpressionInputSchema,
  type CatalogExpressionInput,
} from '../catalog/catalog_expression_input.ts';

/**
 * Secret declarations from the current workspace's `*.secret.json` files, with
 * the status of each credential. Credential values are never read.
 */
export type ExprFromSecrets = { '@expr/from_secrets': CatalogExpressionInput };

export const exprFromSecretsSchema = ts.exact<ExprFromSecrets>()(
  blocksDocument.def(
    'ExprFromSecrets',
    ts.robject({ '@expr/from_secrets': ts.lazy(() => catalogExpressionInputSchema) }),
  ),
);
