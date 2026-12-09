import { declarationContext } from '../document/authored_context.ts';
import { documentKind } from '../document/document_kinds.ts';
import { templatesContext } from '../templates/template_materialization.ts';
import { workflowsContext } from './workflow_materialization.ts';
import { WorkflowsFileDefinitionNode } from './workflows_file_definition_node.ts';

/** A workflows file declares workflows and the templates they use. */
const workflowsFileContext = declarationContext({
  workflows: workflowsContext,
  templates: templatesContext,
});

/**
 * The file kind of `*.workflows.json`. A document of the kind builds a
 * `WorkflowsFileDefinitionNode`, which holds the definition node of each
 * workflow and the node of each workflow template the file declares.
 */
export const workflowsDocumentKind = documentKind({
  kind: 'workflows_file_definition',
  rootContext: workflowsFileContext,
  entriesKey: WorkflowsFileDefinitionNode.entriesKey,
  definitionNode: (cached) => new WorkflowsFileDefinitionNode(cached),
});
