import { ts } from '@noemata/tinyschema';
import {
  workflowTemplatesDefinitionSchema,
  type WorkflowTemplatesDefinition,
} from '../templates/templates_definition.ts';
import { workflowsDocument } from '../schema_documents.ts';
import { provenanceSchema, type Provenance } from '../document/provenance.ts';
import type { WorkflowsDefinition } from './workflow_definition.ts';
import { workflowsDefinitionSchema } from './workflow_definition.ts';

/**
 * A `*.workflows.json` file: a bundle of named workflow definitions,
 * addressable by `<file-id>#<workflow-name>`. Placed in a frame directory it
 * borrows the nearest frame's view (like `*.page.json`); elsewhere it runs on
 * the empty view, with raw SQL.
 */
export interface WorkflowsFileDefinition {
  /**
   * Relative path to the generated JSON Schema for workflows documents
   * (written to `.data/schemas/workflows.json` in the project). Lets editors
   * validate and autocomplete `*.workflows.json`.
   */
  $schema?: string;
  /** The integration whose pack installed the file. A file without the field was written by a user. */
  provenance?: Provenance;
  workflows: WorkflowsDefinition;
  /** Templates available only within this file. */
  templates?: WorkflowTemplatesDefinition;
}

export const workflowsFileDefinitionSchema = ts.exact<WorkflowsFileDefinition>()(
  workflowsDocument.def(
    'WorkflowsFile',
    ts.object(
      {
        $schema: ts.string(),
        provenance: provenanceSchema,
        workflows: workflowsDefinitionSchema,
        templates: ts.lazy(() => workflowTemplatesDefinitionSchema),
      },
      { required: ['workflows'], additionalProperties: false },
    ),
  ),
);
