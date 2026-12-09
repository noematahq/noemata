import { WORKFLOW_CATALOG, type WorkflowListingRow } from '../../../../catalog/workflow_catalog.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { WorkspaceCatalogExpression } from '../catalog/workspace_catalog_expression.ts';

/** `@expr/from_workflows`: the workspace's workflows, listed as a catalog table. */
class FromWorkflowsExpression extends WorkspaceCatalogExpression<WorkflowListingRow> {
  constructor(env: ExpressionEnvironment) {
    super(env, WORKFLOW_CATALOG);
  }
}

export default FromWorkflowsExpression;
