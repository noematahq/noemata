import type { TemplateCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import { TEMPLATE_CATALOG } from '../../../../catalog/template_catalog.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { WorkspaceCatalogExpression } from '../catalog/workspace_catalog_expression.ts';

/** `@expr/from_templates`: the workspace's templates, listed as a catalog table. */
class FromTemplatesExpression extends WorkspaceCatalogExpression<TemplateCatalogRow> {
  constructor(env: ExpressionEnvironment) {
    super(env, TEMPLATE_CATALOG);
  }
}

export default FromTemplatesExpression;
