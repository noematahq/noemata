import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import type { ConnectorDefinition } from '@noemata/frames-schema/connectors/connectors_file_definition.ts';
import {
  templateDefinitionNodes,
  type NodeMerge,
  type TemplatePartial,
} from '../document/definition_nodes.ts';
import { ParameterizedDefinitionNode } from '../templates/parameterized_definition_node.ts';
import { ConnectorDefinitionNode } from './connector_definition_node.ts';

/** A `partial` connector template: a connector with unbound configuration parameters. */
export class ParameterizedConnectorDefinitionNode extends ParameterizedDefinitionNode<
  'parameterized_connector_definition',
  ConnectorDefinition,
  ConnectorDefinitionNode<ConnectorDefinition>
> {
  #inputCollisions: readonly string[] | undefined;

  constructor(
    name: string,
    partial: TemplatePartial<ConnectorDefinition>,
    definition: ConnectorDefinitionNode<ConnectorDefinition>,
  ) {
    super('parameterized_connector_definition', { name, partial, definition });
  }

  /**
   * The names that the template declares both as a parameter and as an
   * `input` property, found on the first read. Parameters and input bind into
   * one context, so a use of a template with such a name fails.
   */
  get inputCollisions(): readonly string[] {
    this.recordCall('inputCollisions', this.#inputCollisions !== undefined);
    if (this.#inputCollisions === undefined) {
      const { properties } = this.parameters;
      const declared = isPlainObject(properties) ? properties : {};
      const input = this.definition.definition.input?.properties;
      this.#inputCollisions = isPlainObject(input)
        ? Object.keys(input).filter((name) => name in declared)
        : [];
    }
    return this.#inputCollisions;
  }
}

/** The node of a connector template: the body of a `reference`, or a `partial`. */
export type ConnectorTemplateNode =
  ConnectorDefinitionNode<ConnectorDefinition> | ParameterizedConnectorDefinitionNode;

/** A definition node that holds the connector template nodes of its document. */
export interface ConnectorTemplatesHolder {
  readonly connectorTemplates: ReadonlyMap<string, ConnectorTemplateNode>;
}

const BUILD = {
  definition: (name: string, pointer: string, body: ConnectorDefinition) =>
    new ConnectorDefinitionNode(name, pointer, body),
  parameterized: (
    name: string,
    partial: TemplatePartial<ConnectorDefinition>,
    definition: ConnectorDefinitionNode<ConnectorDefinition>,
  ) => new ParameterizedConnectorDefinitionNode(name, partial, definition),
};

/**
 * Builds the node of each connector template in `templates.connectors` of
 * `root`, the parsed value of a document, by name. A merge keeps the base's
 * node of each unchanged template.
 */
export function connectorTemplateNodes(
  root: unknown,
  merge: NodeMerge<ConnectorTemplatesHolder> | null,
): ReadonlyMap<string, ConnectorTemplateNode> {
  return templateDefinitionNodes(
    root,
    'connectors',
    BUILD,
    merge?.baseValue,
    merge?.base.connectorTemplates,
  );
}
