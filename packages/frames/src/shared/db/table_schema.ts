import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import {
  compileTableSchemaQuery,
  tableSchemaShape,
} from '@noemata/sql/compile/compile_table_schema.ts';
import type { ViewSpec } from '@noemata/sql/compile/view_spec.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { LoweredParameterizedViewNode } from '../view/model/parameterized_view_node.ts';
import { LevelFilters } from './level_filters.ts';
import { LevelWindows } from './level_windows.ts';
import type { QueryLevels } from './level_windows.ts';
import { LevelShape, ROOT_PLACEHOLDERS } from './level_shape.ts';
import { levelParameters, levelSpec, OWN_TABLE_SPECS } from './level_spec.ts';
import type { TableSchemaShape } from './table_schema_shape.ts';

/**
 * The exposed columns of one table of a lowered parameterized view in one dialect:
 * its shape and its schema query, each computed on the first read.
 */
export class TableSchema implements InternedHolder {
  readonly #view: LoweredParameterizedViewNode;
  readonly #dialect: QueryDialect;
  readonly #table: string;
  #spec: ViewSpec | undefined;
  #shape: TableSchemaShape | undefined;
  #query: CompiledQuery | undefined;

  constructor(view: LoweredParameterizedViewNode, dialect: QueryDialect, table: string) {
    this.#view = view;
    this.#dialect = dialect;
    this.#table = table;
  }

  /** Passes the view and the kept spec, shape and query to `mark`. */
  markInterned(mark: InternedMark): void {
    mark.node(this.#view);
    mark.value(this.#spec);
    mark.value(this.#shape);
    // The query's interning table is the table of the view's builders, which the mark does not enter.
    if (this.#query !== undefined) {
      mark.node(this.#query.node);
      mark.value(this.#query.parameters);
    }
  }

  /** See {@link TableSchemaShape}. */
  shape(): TableSchemaShape {
    // The shape's levels are the relation's levels, which have no time range
    // under the empty context. They take literals and bind no parameter.
    return (this.#shape ??= tableSchemaShape(this.#root(), this.#table, this.#dialect, {
      levels: this.#levels().levels,
    }));
  }

  /**
   * The schema query of the table and the parameters its levels bind; the
   * deployment name is bound by the caller.
   */
  query(): CompiledQuery {
    if (this.#query === undefined) {
      const { levels, parameters } = this.#levels();
      const node = compileTableSchemaQuery(this.#root(), this.#table, this.#dialect, { levels });
      this.#query = { node, parameters, interning: this.#view.cached.layer };
    }
    return this.#query;
  }

  /** The view spec under the empty context. */
  #root(): ViewSpec {
    if (this.#spec === undefined) {
      const shape = LevelShape.of({}, LevelFilters.none, ROOT_PLACEHOLDERS);
      this.#spec = {
        ...levelSpec(this.#view, shape, this.#dialect, OWN_TABLE_SPECS),
        parameters: levelParameters(this.#view, {}, shape, LevelFilters.none).read,
      };
    }
    return this.#spec;
  }

  /** The nested-level specs of one schema query against the empty context. */
  #levels(): QueryLevels {
    return new LevelWindows(this.#dialect).levels(this.#view, this.#root());
  }
}

/**
 * How the exposed columns of `table` in `view` decompose for `dialect`. The
 * instance keeps one schema per table name it is asked for, including a
 * physical table the empty view reads as written.
 */
export function tableSchemaShapeOf(
  view: LoweredParameterizedViewNode,
  dialect: QueryDialect,
  table: string,
): TableSchemaShape {
  return view.tableSchema(dialect, table, newTableSchema).shape();
}

/**
 * The schema query of `table` in `view` for `dialect` and the parameters its
 * levels bind, without the deployment name.
 */
export function tableSchemaQueryOf(
  view: LoweredParameterizedViewNode,
  dialect: QueryDialect,
  table: string,
): CompiledQuery {
  return view.tableSchema(dialect, table, newTableSchema).query();
}

/** A new {@link TableSchema} of `table` in `view` for `dialect`, as the view keeps it. */
function newTableSchema(
  view: LoweredParameterizedViewNode,
  dialect: QueryDialect,
  table: string,
): TableSchema {
  return new TableSchema(view, dialect, table);
}
