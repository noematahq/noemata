import type { Definition, JSONSchemaObjectType, Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { blockSchema, type Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { formConfigureSchema, type FormConfigure } from '../forms/form_definition.ts';
import { templatesDocument } from '../schema_documents.ts';
import {
  templateExpressionSchema,
  invocationStepSchema,
  type InvocationStep,
  type TemplateExpression,
} from '../effects/template_expression.ts';
import type { WorkflowExecute } from '../workflows/workflow_definition.ts';
import { workflowExecuteSchema } from '../workflows/workflow_definition.ts';
import {
  resourceKindEntrySchema,
  type ResourceTemplate,
} from '../db/resources/resources_file_definition.ts';
import {
  connectorDefinitionSchema,
  type ConnectorDefinition,
} from '../connectors/connectors_file_definition.ts';

interface TemplatePartial<T> {
  partial: {
    parameters: JSONSchemaObjectType;
    /** How a host collects the parameters. Derived from `parameters` when omitted. */
    configure?: FormConfigure;
    template: T;
  };
}

interface TemplateReference<T> {
  reference: T;
}

export type TemplateDefinition<T> = TemplatePartial<T> | TemplateReference<T>;

/** The `partial` envelope: `parameters`, an optional `configure`, and the body `template`. */
function partialSchema<T>(template: Schema<T>): Schema<TemplatePartial<T>['partial']> {
  return ts.object(
    {
      parameters: ts.robject({
        type: ts.string('object'),
        properties: ts.object({}),
      }),
      configure: ts.lazy(() => formConfigureSchema),
      template,
    },
    { required: ['parameters', 'template'], additionalProperties: false },
  );
}

const templateDefinitionSchema = ts.generic(
  'TemplateDefinition',
  {
    node: ts.anyOf([
      ts.lazy(() => blockSchema),
      ts.lazy(() => templateExpressionSchema),
      ts.lazy(() => invocationStepSchema),
    ]),
  },
  (slots) => {
    return ts.taggedUnion([
      ts.robject({ reference: slots.node }, { additionalProperties: false }),
      ts.robject({ partial: partialSchema(slots.node) }, { additionalProperties: false }),
    ]);
  },
);

type TemplateDefinitionBlock = TemplateDefinition<Block>;

const templateDefinitionBlockSchema: Definition<TemplateDefinitionBlock> = templatesDocument.def(
  'TemplateDefinitionBlock',
  templateDefinitionSchema({
    node: ts.lazy(() => blockSchema),
  }),
);

const templateDefinitionExpressionSchema: Definition<TemplateDefinitionExpression> =
  templatesDocument.def(
    'TemplateDefinitionExpression',
    templateDefinitionSchema({
      node: ts.lazy(() => ts.anyOf([templateExpressionSchema, invocationStepSchema])),
    }),
  );
type TemplateDefinitionExpression = TemplateDefinition<TemplateExpression | InvocationStep>;

/** Executable body contributed by one named workflow template. */
export interface WorkflowTemplate {
  execute: WorkflowExecute;
}

const workflowTemplateSchema = templatesDocument.def(
  'WorkflowTemplate',
  ts.object(
    { execute: ts.lazy(() => workflowExecuteSchema) },
    { required: ['execute'], additionalProperties: false },
  ),
);

/**
 * The `reference` / `partial` envelope around one template body kind. The body
 * is referenced lazily because the kinds' schemas import this module.
 */
function bodyTemplateDefinitionSchema<T>(
  name: string,
  body: () => Schema<T>,
): Definition<TemplateDefinition<T>> {
  return templatesDocument.def(
    name,
    ts.taggedUnion([
      ts.robject({ reference: ts.lazy(body) }, { additionalProperties: false }),
      ts.robject({ partial: partialSchema(ts.lazy(body)) }, { additionalProperties: false }),
    ]),
  );
}

export const templateDefinitionWorkflowSchema = bodyTemplateDefinitionSchema<WorkflowTemplate>(
  'TemplateDefinitionWorkflow',
  () => workflowTemplateSchema,
);

export const templateDefinitionResourceSchema = bodyTemplateDefinitionSchema<ResourceTemplate>(
  'TemplateDefinitionResource',
  () => resourceKindEntrySchema,
);

export const templateDefinitionConnectorSchema = bodyTemplateDefinitionSchema<ConnectorDefinition>(
  'TemplateDefinitionConnector',
  () => connectorDefinitionSchema,
);

/** The kinds of template that a `templates` section declares. */
export type TemplateKind = 'block' | 'expression' | 'workflow' | 'resource' | 'connector';

export interface TemplatesDefinition {
  blocks?: { [x: string]: TemplateDefinitionBlock };
  expressions?: { [x: string]: TemplateDefinitionExpression };
  workflows?: { [x: string]: TemplateDefinition<WorkflowTemplate> };
  resources?: { [x: string]: TemplateDefinition<ResourceTemplate> };
  connectors?: { [x: string]: TemplateDefinition<ConnectorDefinition> };
}

// circular references
export const templatesDefinitionSchema: Definition<TemplatesDefinition> = templatesDocument.def(
  'TemplatesDefinition',
  ts.object(
    {
      blocks: ts.object({}, { additionalProperties: templateDefinitionBlockSchema }),
      expressions: ts.object({}, { additionalProperties: templateDefinitionExpressionSchema }),
      workflows: ts.object({}, { additionalProperties: templateDefinitionWorkflowSchema }),
      resources: ts.object({}, { additionalProperties: templateDefinitionResourceSchema }),
      connectors: ts.object({}, { additionalProperties: templateDefinitionConnectorSchema }),
    },
    { additionalProperties: false },
  ),
);

/** Template kinds available in page files. */
export type PageTemplatesDefinition = Pick<TemplatesDefinition, 'blocks' | 'expressions'>;

export const pageTemplatesDefinitionSchema: Definition<PageTemplatesDefinition> =
  templatesDocument.def(
    'PageTemplatesDefinition',
    ts.object(
      {
        blocks: ts.object({}, { additionalProperties: templateDefinitionBlockSchema }),
        expressions: ts.object({}, { additionalProperties: templateDefinitionExpressionSchema }),
      },
      { additionalProperties: false },
    ),
  );

/** Template kinds available in resources files. */
export type ResourceTemplatesDefinition = Pick<TemplatesDefinition, 'resources'>;

export const resourceTemplatesDefinitionSchema: Definition<ResourceTemplatesDefinition> =
  templatesDocument.def(
    'ResourceTemplatesDefinition',
    ts.object(
      {
        resources: ts.object({}, { additionalProperties: templateDefinitionResourceSchema }),
      },
      { additionalProperties: false },
    ),
  );

/** Template kinds available in connectors files. */
export type ConnectorTemplatesDefinition = Pick<TemplatesDefinition, 'connectors'>;

export const connectorTemplatesDefinitionSchema: Definition<ConnectorTemplatesDefinition> =
  templatesDocument.def(
    'ConnectorTemplatesDefinition',
    ts.object(
      {
        connectors: ts.object({}, { additionalProperties: templateDefinitionConnectorSchema }),
      },
      { additionalProperties: false },
    ),
  );

/** Private helpers declared by a workflows file, including its guides. */
export type WorkflowTemplatesDefinition = Pick<
  TemplatesDefinition,
  'blocks' | 'expressions' | 'workflows'
>;

export const workflowTemplatesDefinitionSchema: Definition<WorkflowTemplatesDefinition> =
  templatesDocument.def(
    'WorkflowTemplatesDefinition',
    ts.object(
      {
        blocks: ts.object({}, { additionalProperties: templateDefinitionBlockSchema }),
        expressions: ts.object({}, { additionalProperties: templateDefinitionExpressionSchema }),
        workflows: ts.object({}, { additionalProperties: templateDefinitionWorkflowSchema }),
      },
      { additionalProperties: false },
    ),
  );
