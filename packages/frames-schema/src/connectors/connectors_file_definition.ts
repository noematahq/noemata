import { atMostOneOf, ts, type Definition, type JSONSchemaObjectType } from '@noemata/tinyschema';
import {
  connectorsDocument,
  connectorsOverridesDocument,
  NODE_ID_PATTERN,
} from '../schema_documents.ts';
import {
  invocationStepSchema,
  templateExpressionSchema,
  type InvocationStep,
  type TemplateExpression,
} from '../effects/template_expression.ts';
import {
  connectorTemplatesDefinitionSchema,
  type ConnectorTemplatesDefinition,
} from '../templates/templates_definition.ts';
import {
  templateUseInputSchema,
  type TemplateUseInput,
} from '../templates/use_template_input_schema.ts';
import { provenanceSchema, type Provenance } from '../document/provenance.ts';

/** What a connector does when a workflow invokes it. */
export interface ConnectorDefinition {
  description?: string;
  /** JSON Schema object for the values a workflow call supplies through `params`. */
  input?: JSONSchemaObjectType;
  /**
   * Effect-capable expression that reads configuration and invocation input
   * from its context with `@expr/get`.
   */
  execute: TemplateExpression | InvocationStep;
}

/** Reference to a connector template; `params` supplies its configuration values. */
export type ConnectorUseInput = TemplateUseInput;

/** Field of every connectors file entry, beside its definition or `use`. */
interface ConnectorEntryState {
  /**
   * Whether workflows may invoke the connector. Disabled entries are validated,
   * and references to them fail validation and execution. An overlay can enable
   * an entry shipped by a pack.
   */
  enabled: boolean;
}

/** Connectors file entry: an inline connector, or a use of a connector template. */
export type ConnectorEntryDefinition = ConnectorEntryState &
  (ConnectorDefinition | { use: ConnectorUseInput });

/** Connector declarations keyed by entry name. */
export interface ConnectorsFileDefinition {
  /** Relative path to the generated schema in `.data/schemas/connectors.json`. */
  $schema?: string;
  /** The integration whose pack installed the file. A file without the field was written by a user. */
  provenance?: Provenance;
  connectors: Record<string, ConnectorEntryDefinition>;
  /** Templates available only within this file. */
  templates?: ConnectorTemplatesDefinition;
}

const inputSchema = ts.robject(
  { type: ts.string('object'), properties: ts.object({}) },
  { description: 'JSON Schema object for the values an invocation supplies.' },
);

const connectorDefinitionProperties = () => ({
  description: ts.string(),
  input: inputSchema,
  execute: ts.lazy(() => ts.anyOf([templateExpressionSchema, invocationStepSchema])),
});

/** A connector definition, as authored inline or as a connector template body. */
export const connectorDefinitionSchema: Definition<ConnectorDefinition> = connectorsDocument.def(
  'ConnectorDefinition',
  ts.object(connectorDefinitionProperties(), {
    required: ['execute'],
    additionalProperties: false,
  }),
);

const enabledSchema = ts.boolean({
  description: 'Whether workflows may invoke the connector. A disabled entry is validated only.',
});

const entryNamesSchema = ts.string({ pattern: NODE_ID_PATTERN.source });

/**
 * An entry is a definition (`execute`, with optional `description` and
 * `input`) or a `use`; `atMostOneOf` keeps `execute` and `use` apart while
 * the closed object reports field errors at the offending field.
 */
const connectorEntrySchema: Definition<ConnectorEntryDefinition> = connectorsDocument.def(
  'ConnectorEntry',
  ts.allOf([
    ts.object(
      { ...connectorDefinitionProperties(), use: templateUseInputSchema, enabled: enabledSchema },
      { required: ['enabled'], additionalProperties: false, ...atMostOneOf(['execute', 'use']) },
    ),
    ts.raw<ConnectorEntryDefinition>({
      anyOf: [
        { type: 'object', properties: {}, required: ['execute'] },
        { type: 'object', properties: {}, required: ['use'] },
      ],
    }),
  ]),
);

const connectorEntriesSchema: Definition<Record<string, ConnectorEntryDefinition>> =
  connectorsDocument.def(
    'ConnectorEntries',
    ts.object({}, { additionalProperties: connectorEntrySchema, propertyNames: entryNamesSchema }),
  );

export const connectorsFileDefinitionSchema = ts.exact<ConnectorsFileDefinition>()(
  connectorsDocument.def(
    'ConnectorsFile',
    ts.object(
      {
        $schema: ts.string(),
        provenance: provenanceSchema,
        connectors: connectorEntriesSchema,
        templates: ts.lazy(() => connectorTemplatesDefinitionSchema),
      },
      { required: ['connectors'], additionalProperties: false },
    ),
  ),
);

/**
 * Sets `enabled`, fields to update on an inline entry, or a `use` that
 * replaces the entry's definition. An override names at least one of them and
 * not both `execute` and `use`.
 */
export type ConnectorEntryOverride = Partial<ConnectorDefinition> & {
  enabled?: boolean;
  use?: ConnectorUseInput;
};

/**
 * Defines connector overrides. Inline fields merge onto an inline entry; `use`
 * replaces the entry's definition. The merged file must satisfy the connectors
 * schema.
 */
export interface ConnectorsFileDefinitionOverride {
  $schema?: string;
  connectors?: Record<string, ConnectorEntryOverride>;
  templates?: ConnectorTemplatesDefinition;
}

const connectorEntryOverrideSchema: Definition<ConnectorEntryOverride> =
  connectorsOverridesDocument.def(
    'ConnectorEntryOverride',
    ts.object(
      { ...connectorDefinitionProperties(), use: templateUseInputSchema, enabled: enabledSchema },
      { additionalProperties: false, minProperties: 1, ...atMostOneOf(['execute', 'use']) },
    ),
  );

export const connectorsFileDefinitionOverrideSchema: Definition<ConnectorsFileDefinitionOverride> =
  connectorsOverridesDocument.def(
    'ConnectorsFileOverride',
    ts.object(
      {
        $schema: ts.string(),
        connectors: ts.object(
          {},
          { additionalProperties: connectorEntryOverrideSchema, propertyNames: entryNamesSchema },
        ),
        templates: ts.lazy(() => connectorTemplatesDefinitionSchema),
      },
      { additionalProperties: false },
    ),
  );
