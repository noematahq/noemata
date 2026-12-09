import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  catalogExpressionInputSchema,
  type CatalogExpressionInput,
} from '../catalog/catalog_expression_input.ts';

/**
 * Resolved workflow definitions in the current workspace, including disabled
 * workflows.
 */
export type ExprFromWorkflows = { '@expr/from_workflows': CatalogExpressionInput };

export const exprFromWorkflowsSchema = ts.exact<ExprFromWorkflows>()(
  blocksDocument.def(
    'ExprFromWorkflows',
    ts.robject({ '@expr/from_workflows': ts.lazy(() => catalogExpressionInputSchema) }),
  ),
);
