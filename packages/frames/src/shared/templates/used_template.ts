import { createValidatorFromSchema } from '@noemata/tinyschema';
import { TEMPLATE_KINDS } from '@noemata/frames-schema/templates/template_kinds.ts';
import {
  templateDefinitionConnectorSchema,
  templateDefinitionResourceSchema,
  templateDefinitionWorkflowSchema,
  type TemplatesDefinition,
} from '@noemata/frames-schema/templates/templates_definition.ts';
import type { ConnectorTemplateNode } from '../connectors/parameterized_connector_definition_node.ts';
import type { ResourceTemplateNode } from '../db/resources/parameterized_resource_definition_node.ts';
import type { DocumentDefinitionNode } from '../document/document_definition_node.ts';
import type {
  EntryDefinitionNode,
  EntryTemplateKind,
  TemplateUse,
} from '../document/entry_definition_node.ts';
import type { MergedDocument } from '../document/merged_document.ts';
import type { WorkflowTemplateNode } from '../workflows/parameterized_workflow_definition_node.ts';
import { ParameterizedDefinitionNode } from './parameterized_definition_node.ts';
import {
  bindReferenceParameters,
  bindTemplateParameters,
  ENTRY_TEMPLATE_LABELS,
  prepareEntryTemplateParameters,
} from './resolve_template_parameters.ts';
import { TemplateParameterError } from './template_parameter_error.ts';
import type { ContextDocument } from './template_registry.ts';
import { assertTemplateVisibility } from './template_visibility_error.ts';

/** The node of a template of each kind that an entry names with `use`. */
export interface TemplateNodes {
  resource: ResourceTemplateNode;
  connector: ConnectorTemplateNode;
  workflow: WorkflowTemplateNode;
}

/** The document that holds the entries of each kind. */
interface EntriesDocuments {
  resource: MergedDocument<'resources_file_definition'>;
  connector: MergedDocument<'connectors_file_definition'>;
  workflow: MergedDocument<'workflows_file_definition'>;
}

/** What the readers of a `use` need to know about one template kind. */
interface TemplateKindReader<K extends EntryTemplateKind> {
  /** Whether a `reference` or `partial` envelope satisfies the template schema of the kind. */
  readonly valid: (envelope: unknown) => boolean;
  /**
   * The template nodes of the kind that the document of `definition` built: a
   * templates document builds the nodes of every kind, and an entries
   * document those of its own kind. `undefined` for any other file kind.
   */
  readonly nodes: (
    definition: DocumentDefinitionNode,
  ) => ReadonlyMap<string, TemplateNodes[K]> | undefined;
}

const TEMPLATES: { readonly [K in EntryTemplateKind]: TemplateKindReader<K> } = {
  resource: {
    valid: schemaValidity(templateDefinitionResourceSchema),
    nodes: (definition) => definition.resourceTemplates,
  },
  connector: {
    valid: schemaValidity(templateDefinitionConnectorSchema),
    nodes: (definition) => definition.connectorTemplates,
  },
  workflow: {
    valid: schemaValidity(templateDefinitionWorkflowSchema),
    nodes: (definition) => definition.workflowTemplates,
  },
};

/** Whether a value satisfies `schema`. The validator is compiled on the first call. */
function schemaValidity(
  schema: Parameters<typeof createValidatorFromSchema>[0],
): (value: unknown) => boolean {
  let validator: ReturnType<typeof createValidatorFromSchema> | undefined;
  return (value) =>
    (validator ??= createValidatorFromSchema(schema)).validate(value).errors.length === 0;
}

/** The template that an entry uses. */
export interface UsedTemplate<K extends EntryTemplateKind> {
  /** The parsed `use` of the entry. */
  readonly use: TemplateUse;
  /** The node that the declaring document built for the template. */
  readonly template: TemplateNodes[K];
  /** The `templates` section of the file that declares the template. */
  readonly templates: TemplatesDefinition | undefined;
}

/**
 * The template that `entry` names with its `use`: a template of `local`, the
 * entry's own document, or of the template file among `sources` that the ref
 * names. The node is read from the definition node of the declaring
 * document, whichever file kind it has. With `validate`, the template is
 * checked against the template schema of its kind, once per template. Throws a `TemplateParameterError` for a ref
 * that names no template, for a template that is not valid, and for the
 * string shorthand against a `partial` template, and a
 * `TemplateVisibilityError` for a template that is private to another file.
 */
export function usedTemplate<K extends EntryTemplateKind>(
  entry: EntryDefinitionNode<string, object> & { readonly templateKind: K },
  local: EntriesDocuments[K],
  sources: readonly ContextDocument[],
  { validate }: { validate: boolean },
): UsedTemplate<K> {
  const { use, templateKind: kind } = entry;
  if (use === null) {
    throw new TypeError(`The ${kind} "${entry.name}" names no template.`);
  }
  const reader: TemplateKindReader<K> = TEMPLATES[kind];
  assertTemplateVisibility(use.fileId, local.path);
  const source =
    use.fileId === local.path
      ? undefined
      : sources.find((candidate) => candidate.fileId === use.fileId);
  const templates: TemplatesDefinition | undefined =
    use.fileId === local.path ? local.definition.templates : source?.templates;
  const declaring = use.fileId === local.path ? local : source?.document;
  const template =
    declaring === undefined ? undefined : reader.nodes(declaring.definitionNode)?.get(use.name);
  if (
    template === undefined &&
    templates?.[TEMPLATE_KINDS[kind].section]?.[use.name] === undefined
  ) {
    throw new TemplateParameterError(`No ${kind} template "${use.ref}".`);
  }
  // A template without a node holds no `reference` or `partial` body.
  if (template === undefined || (validate && !validTemplate(template, reader.valid))) {
    throw new TemplateParameterError(
      `${ENTRY_TEMPLATE_LABELS[kind]} template "${use.ref}" is invalid in "${use.fileId}".`,
    );
  }
  // The string shorthand names a `reference` template and binds no params. A
  // `partial` requires the object form, also when every param has a default,
  // so that the binding is explicit.
  if (use.params === null && template instanceof ParameterizedDefinitionNode) {
    throw new TemplateParameterError(
      `${ENTRY_TEMPLATE_LABELS[kind]} template "${use.ref}" accepts parameters; use the object form { ref, params }.`,
    );
  }
  return { use, template, templates };
}

/**
 * The param values of `use` for `template`: the supplied values over the
 * defaults of the parameter schema, validated against it. A `reference`
 * template takes no params. The node of a `partial` template keeps the
 * checked schema and its compiled validator. Throws a
 * `TemplateParameterError` or a `ValidationError` for a schema or values that
 * are not valid.
 */
export function boundUseParameters(
  use: TemplateUse,
  template: TemplateNodes[EntryTemplateKind],
): Record<string, unknown> {
  const label = ENTRY_TEMPLATE_LABELS[template.templateKind];
  const supplied = use.params ?? {};
  return template instanceof ParameterizedDefinitionNode
    ? bindTemplateParameters(
        template.preparedParameters(prepareEntryTemplateParameters),
        supplied,
        label,
      )
    : bindReferenceParameters(supplied, label);
}

/** Whether `template` satisfies its template schema. The definition node of its body keeps the result. */
function validTemplate(
  template: TemplateNodes[EntryTemplateKind],
  valid: (envelope: unknown) => boolean,
): boolean {
  if (template instanceof ParameterizedDefinitionNode) {
    const { partial } = template;
    return template.definition.validTemplate(() => valid({ partial }));
  }
  return template.validTemplate(() => valid({ reference: template.definition }));
}
