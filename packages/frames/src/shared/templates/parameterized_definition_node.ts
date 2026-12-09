import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { JSONSchemaObjectType } from '@noemata/tinyschema';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import type { TemplatePartial } from '../document/definition_nodes.ts';
import type { EntryDefinitionNode, EntryTemplateKind } from '../document/entry_definition_node.ts';
import type { PreparedTemplateParameters } from './resolve_template_parameters.ts';

export interface ParameterizedDefinitionBody<T, N> {
  /** The template name in its `templates` section. */
  readonly name: string;
  /** The authored `partial` envelope: the parameter schema, `configure`, and the body. */
  readonly partial: TemplatePartial<T>;
  /** The definition node of the body. Its fields read the parameters through expressions. */
  readonly definition: N;
}

/**
 * A `partial` template of one kind: a definition with unbound parameters. The
 * declaring document builds the node when it parses. A `use` supplies the
 * parameter values when its entry resolves. The module imports no schema or
 * validator: a reader passes the function that prepares the parameter schema.
 */
export abstract class ParameterizedDefinitionNode<
  K extends string,
  T,
  N extends EntryDefinitionNode<string, object>,
> extends QueryObjectNode<K, ParameterizedDefinitionBody<T, N>> {
  /** Passes the definition node of the body to `mark`. The partial is authored data. */
  override markInterned(mark: InternedMark): void {
    mark.node(this.body.definition);
  }

  #preparedParameters: PreparedTemplateParameters | undefined;

  get name(): string {
    return this.body.name;
  }

  /** See {@link ParameterizedDefinitionBody.partial}. */
  get partial(): TemplatePartial<T> {
    return this.body.partial;
  }

  /** The JSON Schema of the parameters. */
  get parameters(): JSONSchemaObjectType {
    return this.body.partial.parameters;
  }

  get definition(): N {
    return this.body.definition;
  }

  /** The kind of the template, which the definition node of the body declares. */
  get templateKind(): N['templateKind'] {
    return this.body.definition.templateKind;
  }

  /**
   * The checked parameter schema with its defaults and its compiled
   * validator, which `prepare` returns for {@link parameters}.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the parameters and the template kind
   * alone, and every caller passes the same function. The node owns it.
   */
  preparedParameters(
    prepare: (
      parameters: JSONSchemaObjectType,
      kind: EntryTemplateKind,
    ) => PreparedTemplateParameters,
  ): PreparedTemplateParameters {
    this.recordCall('preparedParameters', this.#preparedParameters !== undefined);
    return (this.#preparedParameters ??= prepare(this.parameters, this.templateKind));
  }
}
