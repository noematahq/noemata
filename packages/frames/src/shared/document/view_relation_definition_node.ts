import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { ViewTimeseriesExtend } from '@noemata/frames-schema/view/view_definition.ts';
import type { ViewTableFrom } from '@noemata/frames-schema/view/view_from.ts';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import type { ViewScalarsDefinitionNode } from './view_scalars_definition_node.ts';

/**
 * The fields a `table` entry states. A field the entry does not state is
 * `undefined`. A document parses before schema validation, so a required
 * field may be absent.
 */
export interface ViewTableDefinitionBody {
  /** The authored `from`, which `resolveViewNode` resolves against the view's names. */
  readonly from: ViewTableFrom | undefined;
  readonly where: QueryExpressionNode | undefined;
  /** The entry's `with` map. */
  readonly scalars: ViewScalarsDefinitionNode | undefined;
  /** The values the entry binds to the parameters of the table `from` names. */
  readonly params: ViewScalarsDefinitionNode | undefined;
  readonly timestamp: QueryExpressionNode | undefined;
  readonly disableAutoScope: boolean | undefined;
}

/** The fields a `timeseries` entry states: those of a `table` entry and the series shape. */
export interface ViewTimeseriesDefinitionBody extends Omit<
  ViewTableDefinitionBody,
  'from' | 'scalars'
> {
  readonly from: ViewTableFrom | ViewTimeseriesExtend | undefined;
  readonly scalars: ViewScalarsDefinitionNode | undefined;
  readonly identity: readonly QueryExpressionNode[] | undefined;
  readonly accumulationStart: QueryExpressionNode | undefined;
  readonly descriptive: readonly QueryExpressionNode[] | undefined;
}

/** The fields a `parameterized_table` entry states. */
export interface ViewParameterizedTableDefinitionBody {
  /**
   * The names the table reads without defining them. `undefined` for an
   * entry that states none, which fails the schema.
   */
  readonly parameters: readonly string[] | undefined;
  /** The node of the entry's `table` or `timeseries` body. */
  readonly table: ViewTableDefinitionNode | ViewTimeseriesDefinitionNode;
}

/** One entry of an import's `tables` map: a table the import takes under the importer's name. */
export interface ViewImportTableDefinition {
  /** The imported table's name; the entry's key when `undefined`. */
  readonly from: string | undefined;
  /** The values the entry binds to the imported table's parameters. */
  readonly params: ViewScalarsDefinitionNode | undefined;
  readonly disableAutoScope: boolean;
}

/** The fields an `imports` entry states. */
export interface ViewImportDefinitionBody {
  /**
   * The imported tables: a list of their names, or the entries of a map from
   * the importer's names. `undefined` for an entry that states none, which
   * `resolveViewNode` refuses.
   */
  readonly tables:
    | { readonly list: readonly string[] }
    | { readonly map: ReadonlyMap<string, ViewImportTableDefinition> }
    | undefined;
  readonly where: QueryExpressionNode | undefined;
  /** The import's `with` map. */
  readonly scalars: ViewScalarsDefinitionNode | undefined;
}

/**
 * One `tables` or `imports` entry of a view definition, built when the
 * document parses. The class follows the authored key of the entry. Whether a
 * `tables` entry declares a table or derives from another one depends on the
 * other names of the view, which `resolveViewNode` resolves.
 */
abstract class ViewRelationDefinitionNode<K extends string, B> extends QueryObjectNode<K, B> {
  /** Passes the body, which holds the expressions and the scalars nodes of the relation, to `mark`. */
  override markInterned(mark: InternedMark): void {
    mark.value(this.body);
  }

  /** The fields the entry states. */
  protected override keyContent(): unknown {
    return this.body;
  }
}

/** A `table` entry: a table of rows. */
export class ViewTableDefinitionNode extends ViewRelationDefinitionNode<
  'view_table_definition',
  ViewTableDefinitionBody
> {
  constructor(body: ViewTableDefinitionBody) {
    super('view_table_definition', body);
  }
}

/** A `timeseries` entry: a table whose rows are samples of series. */
export class ViewTimeseriesDefinitionNode extends ViewRelationDefinitionNode<
  'view_timeseries_definition',
  ViewTimeseriesDefinitionBody
> {
  constructor(body: ViewTimeseriesDefinitionBody) {
    super('view_timeseries_definition', body);
  }
}

/** A `parameterized_table` entry: an abstract table and the parameters it reads. */
export class ViewParameterizedTableDefinitionNode extends ViewRelationDefinitionNode<
  'view_parameterized_table_definition',
  ViewParameterizedTableDefinitionBody
> {
  constructor(body: ViewParameterizedTableDefinitionBody) {
    super('view_parameterized_table_definition', body);
  }
}

/** An `imports` entry: the tables taken from another frame's view and what the import adds to them. */
export class ViewImportDefinitionNode extends ViewRelationDefinitionNode<
  'view_import_definition',
  ViewImportDefinitionBody
> {
  constructor(body: ViewImportDefinitionBody) {
    super('view_import_definition', body);
  }
}

/** The node of a `tables` entry. */
export type ViewLocalRelationDefinitionNode =
  ViewTableDefinitionNode | ViewTimeseriesDefinitionNode | ViewParameterizedTableDefinitionNode;
