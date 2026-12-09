import type { ConnectorCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import { CONNECTOR_CATALOG } from '../../../../catalog/connector_catalog.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { WorkspaceCatalogExpression } from '../catalog/workspace_catalog_expression.ts';

/** `@expr/from_connectors`: the workspace's connectors, listed as a catalog table. */
class FromConnectorsExpression extends WorkspaceCatalogExpression<ConnectorCatalogRow> {
  constructor(env: ExpressionEnvironment) {
    super(env, CONNECTOR_CATALOG);
  }
}

export default FromConnectorsExpression;
