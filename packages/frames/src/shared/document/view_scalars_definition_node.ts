import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { ViewScalarDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';

/** The entries of one `with` or `params` map. */
export interface ViewScalarsDefinitionBody {
  /** The definition of each well-formed entry by name, in authored order. */
  readonly definitions: ReadonlyMap<string, ViewScalarDefinition>;
  /** The names of the entries that match no scalar form. Schema diagnostics report them. */
  readonly malformed: readonly string[];
}

/**
 * One `with` or `params` map of a view definition. The document builds the
 * node when it parses. Each definition holds its SQL as an authored node over
 * the interned leaf of its text, which stays unparsed until a dialect reads it.
 */
export class ViewScalarsDefinitionNode extends QueryObjectNode<
  'view_scalars_definition',
  ViewScalarsDefinitionBody
> {
  constructor(body: ViewScalarsDefinitionBody) {
    super('view_scalars_definition', body);
  }

  /** Passes the definitions, which hold the expression or the measure node of each scalar, to `mark`. */
  override markInterned(mark: InternedMark): void {
    mark.value(this.body.definitions);
  }

  /** See {@link ViewScalarsDefinitionBody.definitions}. */
  get definitions(): ReadonlyMap<string, ViewScalarDefinition> {
    return this.body.definitions;
  }

  /** See {@link ViewScalarsDefinitionBody.malformed}. */
  get malformed(): readonly string[] {
    return this.body.malformed;
  }

  /** The definitions and the malformed names. */
  protected override keyContent(): unknown {
    return this.body;
  }
}
