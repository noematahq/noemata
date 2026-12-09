import { NodeRead } from '../node_read.ts';
import type {
  QueryBuilder,
  QueryExpressionNode,
  QueryIdentifierNode,
  QueryNode,
  QueryRelationNode,
  QueryRenderContext,
  QuerySelectItemNode,
  QuerySelectNode,
  QueryTableNode,
  QueryUnqualifiedIdentifierNode,
  QueryWithEntryNode,
} from '../query_node.ts';
import { q } from '../query_node.ts';
import { SELECT_STAR } from '../query_literals.ts';
import { AliasCapturesPhysicalTableError } from './compile_errors.ts';
import type { EntryReach } from './reachability.ts';
import { readsOwnColumn, type ViewTableSpec } from './view_spec.ts';
import type { ScalarEntry } from './with_entries.ts';
import { scalarWithEntries } from './with_entries.ts';

/** A `WITH` scalar candidate with the references of its body. */
export interface AssemblyScalar extends ScalarEntry, EntryReach {}

/** A row-level scalar in a table projection. */
interface ProjectedScalar extends Omit<AssemblyScalar, 'entry'> {
  /** See `ViewScalarSpec.window`. */
  window: boolean;
  /** See `ViewScalarSpec.item`. */
  item: QuerySelectItemNode;
  /** See `ViewScalarSpec.internal`. */
  internal: boolean;
}

/** A view table's source columns and row scalars, with its scan predicate. */
export interface TableProjection {
  /** The CTE alias — the name queries reference and the emitted CTE is named by. */
  name: string;
  /** See `ViewTableSpec.alias`. */
  alias: QueryUnqualifiedIdentifierNode;
  /** The physical table the CTE selects `FROM`; equal to {@link name} unless the alias renames it. */
  table: string;
  /** See `ViewTableSpec.physical`. */
  physical: QueryIdentifierNode;
  /** The relation the CTE selects `FROM` in place of {@link table}; see `ViewTableSpec.relation`. */
  relation?: QueryRelationNode;
  /** The view's WHERE, with the scan narrowing ANDed in where it applies. */
  where?: QueryExpressionNode;
  /** Every row-level scalar; the emitted CTE projects the referenced subset. */
  scalars: ProjectedScalar[];
  /**
   * Explicit source columns when their dependencies are understood. Without
   * them the projection selects the {@link declaredColumns}, or `*` for a
   * table without a declaration.
   */
  columns?: readonly string[];
  /** See `ViewTableSpec.declaredColumns`. */
  declaredColumns?: ReadonlyMap<string, string>;
}

/**
 * Returns the source-column select items for a view table. Uses `columns`
 * when specified; otherwise selects declared columns not replaced by a scalar,
 * or `*` when the table has no declaration.
 */
export function sourceItems(
  build: QueryBuilder,
  columns: readonly string[] | undefined,
  declaredColumns: ReadonlyMap<string, string> | undefined,
  scalars: readonly { readonly name: string }[],
): QuerySelectItemNode[] {
  if (columns !== undefined) {
    return columns.map((name) => build.selectItem(build.ident(name)));
  }
  if (declaredColumns === undefined) {
    return [SELECT_STAR];
  }
  const replaced = new Set(scalars.map((scalar) => scalar.name));
  const items: QuerySelectItemNode[] = [];
  for (const name of declaredColumns.keys()) {
    if (!replaced.has(name)) {
      items.push(build.selectItem(build.ident(name)));
    }
  }
  return items;
}

/**
 * What the passes computed, in the shape assembly reads. The wrapping
 * assembly emits it as is; fusion rewrites `body`, `cses` and `tables` and sets
 * `inline`.
 */
export interface Assembly {
  /** See `ViewSpec.build`. */
  build: QueryBuilder;
  /** The user query, normalised. */
  body: QueryNode;
  /** The `WITH` scalar candidates: top-level bindings plus the promoted aggregates. */
  cses: AssemblyScalar[];
  tables: TableProjection[];
  /** The entry names the body reaches. */
  keep: ReadonlySet<string>;
  /**
   * Whether the body selects columns dynamically, so every scalar stays projected except an
   * internal scalar that reads the column of its own name (see `readsOwnColumn`).
   */
  dynamic: boolean;
  /** See `ViewSpec.hidden`. */
  hidden: ReadonlySet<string>;
  /**
   * Place the prelude on the body's own `WITH` (the body is then a select, and
   * any entries of its own follow the view's) instead of wrapping the body in
   * a derived table.
   */
  inline: boolean;
}

/**
 * The identifier node for a physical table name as a view spells it, built
 * with `build`: a dotted name is a qualified path, and a name holding a
 * backtick or double quote is one quoted identifier.
 */
export function tableRelation(build: QueryBuilder, table: string): QueryIdentifierNode {
  return build.ident(table.includes('`') || table.includes('"') ? table : table.split('.'));
}

/**
 * The physical table `table` of the view table `alias` with the identifiers
 * its spec holds (see `ViewTableSpec.alias`), built with `build`.
 */
export function tableIdentifiers(
  build: QueryBuilder,
  alias: string,
  table: string,
): Pick<ViewTableSpec, 'alias' | 'table' | 'physical'> {
  return {
    alias: build.unqualifiedIdentifier(alias),
    table,
    physical: tableRelation(build, table),
  };
}

/** The relation a projection selects `FROM`: its structured relation, or its physical table. */
export function projectionRelation(
  projection: Pick<TableProjection, 'physical' | 'relation'>,
): QueryRelationNode {
  return projection.relation ?? projection.physical;
}

/**
 * Emit the assembled statement: the reachable `WITH` scalars, then a CTE per
 * reachable table that still contributes something, then the body — inline
 * under that prelude, or wrapped as `SELECT * FROM (<body>)`.
 *
 * Each table CTE projects its required source columns, or `*` when unknown,
 * plus the row scalars the body reaches (every scalar when the body selects
 * columns dynamically, except an internal scalar that reads the column of its
 * own name). A declared table projects its declared columns by name in place
 * of `*` (see {@link sourceItems}). A CTE that prunes to a
 * bare `*` with no WHERE is a no-op and dropped when its alias is its own
 * physical table: a reference resolves to the physical relation. A renaming
 * alias keeps its thin CTE, since nothing else binds the alias, and so does an
 * alias over a structured relation, which only the CTE defines. A declared
 * table whose required columns are unknown keeps its CTE too, because the
 * body would read the undeclared columns of the physical relation.
 *
 * A CTE named after a sibling emitted CTE's physical table is refused
 * ({@link AliasCapturesPhysicalTableError}): a `WITH` name is visible inside
 * its sibling CTE bodies, so the sibling's `FROM <physical>` would read this
 * CTE instead of the physical relation. A self-reference is exempt: a CTE's
 * own name resolves to the physical relation.
 *
 * With nothing to prepend the body stands alone: the wrap exists to scope the
 * view's entries away from the body's own names, and there are none. The wrap
 * carries `context`, the context of a nested level; `undefined` at the root.
 */
export function emitAssembly(
  assembly: Assembly,
  context: QueryRenderContext | undefined,
): QueryNode {
  const { build, body, cses, tables, keep, dynamic, inline } = assembly;
  const entries: QueryWithEntryNode[] = scalarWithEntries(build, cses, keep);

  const emitted: Array<{ projection: TableProjection; scalars: ProjectedScalar[] }> = [];
  const emittedNames = new Set<string>();
  for (const projection of tables) {
    if (!keep.has(projection.name)) {
      continue;
    }
    const scalars = dynamic
      ? projection.scalars.filter(
          (scalar) => !readsOwnColumn(scalar.name, scalar) || keep.has(scalar.name),
        )
      : projection.scalars.filter((scalar) => keep.has(scalar.name));
    if (
      scalars.length === 0 &&
      projection.where === undefined &&
      projection.relation === undefined &&
      projection.name === projection.table &&
      (projection.declaredColumns === undefined || projection.columns !== undefined)
    ) {
      continue;
    }
    emitted.push({ projection, scalars });
    emittedNames.add(projection.name);
  }
  for (const { projection } of emitted) {
    if (projection.table !== projection.name && emittedNames.has(projection.table)) {
      throw new AliasCapturesPhysicalTableError(projection.name, projection.table);
    }
  }
  for (const { projection, scalars } of emitted) {
    entries.push(
      q.uncached.cte(
        projection.alias,
        q.uncached.select({
          items: [
            ...sourceItems(build, projection.columns, projection.declaredColumns, scalars),
            ...scalars.map((scalar) => scalar.item),
          ],
          from: projectionRelation(projection),
          ...(projection.where !== undefined ? { where: projection.where } : {}),
        }),
      ),
    );
  }

  if (entries.length === 0) {
    return body;
  }
  if (inline) {
    const select = body as QuerySelectNode;
    const own = select.body.with;
    return q.uncached.select({
      ...select.body,
      with: {
        ...(own?.recursive ? { recursive: true } : {}),
        entries: [...entries, ...(own?.entries ?? [])],
      },
    });
  }
  return q.uncached.select({
    with: { entries },
    items: [SELECT_STAR],
    from: derivedTable(body),
    ...(context !== undefined ? { context } : {}),
  });
}

/** The body as the relation of a `SELECT * FROM (<body>)` wrap. */
function derivedTable(input: QueryNode): QueryTableNode {
  const { kind } = NodeRead.of(input);
  if (
    kind === 'select' ||
    kind === 'set_operation' ||
    kind === 'values' ||
    kind === 'syntax' ||
    kind === 'identifier'
  ) {
    // An invocation of such a node stands for it in a table position.
    return input as QueryTableNode;
  }
  throw new Error(`A ${kind} node is not a query and cannot be wrapped.`);
}
