import type { ConnectorEntryDefinition } from '@noemata/frames-schema/connectors/connectors_file_definition.ts';
import {
  checkTemplateParameterNames,
  EMPTY_PARAMETERS,
} from '../templates/resolve_template_parameters.ts';
import { checkSecretParameterBindings } from '../templates/secret_parameters.ts';
import { TemplateParameterError } from '../templates/template_parameter_error.ts';
import type { ContextDocument } from '../templates/template_registry.ts';
import { usedTemplate } from '../templates/used_template.ts';
import type { MergedDocument } from '../document/merged_document.ts';
import type { ConnectorDefinitionNode } from './connector_definition_node.ts';
import type { ResolvedConnectorEntry } from './connector_entry.ts';
import { ConnectorTemplateError, DuplicateConnectorError } from './connectors_file_errors.ts';
import { ParameterizedConnectorDefinitionNode } from './parameterized_connector_definition_node.ts';

/** Resolved entries and errors from a connectors file. */
export interface ResolvedConnectorEntries {
  entries: ResolvedConnectorEntry[];
  errors: Error[];
}

/**
 * Resolves the definition node of each entry of `document` to a pinned
 * connector. A `use` reads the node of its template from `document` or from
 * `templates`. This checks configuration parameter names and retains their
 * authored values for invocation. With `validate`, each used template is
 * checked against the connector template schema. Returns errors for entries
 * that do not resolve.
 */
export function resolveConnectorEntries(
  document: MergedDocument<'connectors_file_definition'>,
  templates: readonly ContextDocument[],
  { validate }: { validate: boolean },
): ResolvedConnectorEntries {
  const path = document.path;
  const errors: Error[] = [...document.duplicateNames].map(
    (name) => new DuplicateConnectorError(path, name),
  );
  const entries: ResolvedConnectorEntry[] = [];
  for (const node of document.definitionNode.definitions.values()) {
    const { name: key, pointer, definition } = node.body;
    try {
      if ('use' in definition) {
        entries.push(resolveUse(node, document, templates, validate));
      } else {
        rejectSecretInput(`Connector "${key}"`, node);
        const { enabled, ...connector } = definition;
        entries.push({
          key,
          template: null,
          connector: {
            ...connector,
            path,
            source_path: path,
            enabled,
            parameters: EMPTY_PARAMETERS,
            params: {},
          },
          body: node,
          parameterized: null,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(
        new ConnectorTemplateError(
          path,
          key,
          `${pointer}${'use' in definition ? '/use' : ''}`,
          message,
          {
            cause: error,
          },
        ),
      );
    }
  }
  return { entries, errors };
}

/** The entry a `use` produces: the template body with its parameter schema and the supplied values. */
function resolveUse(
  node: ConnectorDefinitionNode<ConnectorEntryDefinition>,
  document: MergedDocument<'connectors_file_definition'>,
  templates: readonly ContextDocument[],
  validate: boolean,
): ResolvedConnectorEntry {
  const { use, template } = usedTemplate(node, document, templates, { validate });
  const parameterized = template instanceof ParameterizedConnectorDefinitionNode;
  const parameters = parameterized ? template.parameters : EMPTY_PARAMETERS;
  const params = use.params ?? {};
  checkTemplateParameterNames(parameters, params, 'Connector');
  checkSecretParameterBindings(parameters, params, 'Connector');
  const body = parameterized ? template.definition : template;
  rejectSecretInput(`Connector template "${use.ref}"`, body);
  if (parameterized && template.inputCollisions.length > 0) {
    throw new TemplateParameterError(
      `Connector template "${use.ref}" declares ${quoted(template.inputCollisions)} both as a parameter and as input.`,
    );
  }
  return {
    key: node.name,
    template: use.ref,
    connector: {
      ...body.definition,
      path: document.path,
      source_path: use.fileId,
      enabled: node.definition.enabled,
      parameters,
      params,
    },
    body,
    parameterized: parameterized ? template : null,
  };
}

/** A call runs in the workflow's scope and cannot carry a credential, so `input` may not declare a secret. */
function rejectSecretInput(subject: string, node: ConnectorDefinitionNode): void {
  if (node.secretInputs.length > 0) {
    throw new TemplateParameterError(
      `${subject} declares input ${quoted(node.secretInputs)} as a secret; credentials are configuration parameters.`,
    );
  }
}

function quoted(names: readonly string[]): string {
  return names.map((name) => `"${name}"`).join(', ');
}
