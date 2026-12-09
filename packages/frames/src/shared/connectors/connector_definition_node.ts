import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type {
  ConnectorDefinition,
  ConnectorEntryDefinition,
} from '@noemata/frames-schema/connectors/connectors_file_definition.ts';
import { secretParameterNames } from '@noemata/frames-schema/templates/template_parameters.ts';
import type { JSONSchemaObjectType } from '@noemata/tinyschema';
import { EntryDefinitionNode } from '../document/entry_definition_node.ts';
import type { PreparedTemplateParameters } from '../templates/resolve_template_parameters.ts';

/** An authored connector: an entry of a connectors file, or the body of a connector template. */
export type AuthoredConnector = ConnectorEntryDefinition | ConnectorDefinition;

const NO_NAMES: readonly string[] = [];

/**
 * One entry of a connectors file, or the body of a connector template. A
 * `use` keeps its template ref and params. An entry resolves with the template
 * it uses (see `resolveConnectorEntries`).
 */
export class ConnectorDefinitionNode<
  D extends AuthoredConnector = AuthoredConnector,
> extends EntryDefinitionNode<'connector_definition', D> {
  #secretInputs: readonly string[] | undefined;
  #preparedInput: PreparedTemplateParameters | null | undefined;

  constructor(name: string, pointer: string, definition: D) {
    super('connector_definition', name, pointer, definition);
  }

  /** The node keeps authored data and no query node. */
  override markInterned(_mark: InternedMark): void {}

  override get templateKind() {
    return 'connector' as const;
  }

  /**
   * The names of the `input` properties that the definition declares as
   * secrets. A `use` declares no input.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * result of the first read, which depends on the definition alone. The
   * node owns it.
   */
  get secretInputs(): readonly string[] {
    this.recordCall('secretInputs', this.#secretInputs !== undefined);
    if (this.#secretInputs === undefined) {
      const { definition } = this.body;
      this.#secretInputs =
        'use' in definition || definition.input === undefined
          ? NO_NAMES
          : secretParameterNames(definition.input);
    }
    return this.#secretInputs;
  }

  /**
   * The checked `input` schema with its defaults and its compiled validator,
   * which `prepare` returns for the schema, or `null` for a definition that
   * declares no input. `@expr/connect` is the one caller and passes
   * `prepareEntryTemplateParameters`, so this module imports no validator.
   *
   * This is a cache of one entry without a key, and the node owns it. The
   * definition of a node does not change, so the entry is built once per
   * node. A `prepare` that throws keeps nothing.
   */
  preparedInput(
    prepare: (input: JSONSchemaObjectType, kind: 'connector') => PreparedTemplateParameters,
  ): PreparedTemplateParameters | null {
    this.recordCall('preparedInput', this.#preparedInput !== undefined);
    if (this.#preparedInput === undefined) {
      const { definition } = this.body;
      this.#preparedInput =
        'use' in definition || definition.input === undefined
          ? null
          : prepare(definition.input, this.templateKind);
    }
    return this.#preparedInput;
  }
}
