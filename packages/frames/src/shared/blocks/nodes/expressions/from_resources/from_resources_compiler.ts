import type { ResourceCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import { RESOURCE_CATALOG } from '../../../../catalog/resource_catalog.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { WorkspaceCatalogExpression } from '../catalog/workspace_catalog_expression.ts';

/** `@expr/from_resources`: the workspace's resources, listed as a catalog table. */
class FromResourcesExpression extends WorkspaceCatalogExpression<ResourceCatalogRow> {
  constructor(env: ExpressionEnvironment) {
    super(env, RESOURCE_CATALOG);
  }
}

export default FromResourcesExpression;
