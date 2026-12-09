import {
  dataContext,
  declarationContext,
  entryWithUseContext,
  mapContext,
  valueContext,
  type AuthoredContext,
} from '../document/authored_context.ts';
import { workflowTemplateContext } from '../workflows/workflow_materialization.ts';

/**
 * The `reference` / `partial` envelope of a template of one kind. `parameters`
 * is a JSON schema and holds no nodes. `configure` holds preview blocks and
 * field options that accept expressions.
 */
function templateDefinitionContext(body: AuthoredContext): AuthoredContext {
  return declarationContext({
    reference: body,
    partial: declarationContext({
      parameters: dataContext,
      configure: valueContext,
      template: body,
    }),
  });
}

/** A `templates` section: each kind maps template names to envelopes around that kind's body. */
export const templatesContext: AuthoredContext = declarationContext({
  blocks: mapContext(templateDefinitionContext(valueContext)),
  expressions: mapContext(templateDefinitionContext(valueContext)),
  workflows: mapContext(templateDefinitionContext(workflowTemplateContext)),
  resources: mapContext(templateDefinitionContext(entryWithUseContext)),
  connectors: mapContext(templateDefinitionContext(entryWithUseContext)),
});
