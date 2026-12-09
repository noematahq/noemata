import type { SecretCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import { SECRET_CATALOG } from '../../../../catalog/secret_catalog.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { WorkspaceCatalogExpression } from '../catalog/workspace_catalog_expression.ts';

/** `@expr/from_secrets`: the workspace's secrets, listed as a catalog table. */
class FromSecretsExpression extends WorkspaceCatalogExpression<SecretCatalogRow> {
  constructor(env: ExpressionEnvironment) {
    super(env, SECRET_CATALOG);
  }
}

export default FromSecretsExpression;
