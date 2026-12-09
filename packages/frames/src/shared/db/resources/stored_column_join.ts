import type { InstalledColumn } from '@noemata/db/resources/installed_resources.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { levelNames } from '@noemata/sql/compile/references.ts';
import type { QueryCatalogs } from '@noemata/sql/query_catalogs.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { ScalarExpression, ScalarExpressions } from '@noemata/sql/compile/scalar_expressions.ts';
import type { QueryExpressionNode, QueryNode } from '@noemata/sql/query_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import type { ParameterizedViewRelationNode } from '../../view/model/parameterized_view_node.ts';
import type { ViewExpressionScalarNode } from '../../view/model/view_scalar_node.ts';
import { conjunctsOf, definitionKey } from './definition_keys.ts';
import type { InstalledResourcesNode } from './installed_resources_node.ts';
import type { DBResourceDriver } from './resource_driver.ts';
import { reachableBindings } from './relation_resources.ts';
import type { ResourceNode } from './resource_node.ts';

/** An installed stored column and the reachable `column` declaration that owns it. */
export interface JoinedStoredColumn {
  readonly column: InstalledColumn;
  readonly declaration: ResourceNode;
}

/** A declared column expression that a view table reads from a stored column. */
export interface JoinedExpression {
  readonly stored: JoinedStoredColumn;
  /**
   * The names the expression references. Inside the body of a scalar of one
   * of these names, the name reads the physical column it shadows, so the
   * expression there means another value.
   */
  readonly names: ReadonlySet<string>;
  /** The node kind of the expression's root, read through a native spelling. */
  readonly kind: QueryNode['kind'];
}

/**
 * The installed stored columns that a view table reads in place of the
 * expressions they store: the `column` declarations reachable from the
 * table (`reachableBindings`) joined with the installed columns of one
 * discovery of the table's physical table (see {@link storedColumnJoin}). The join maps
 * the structural key of each declared expression, parsed in the scope of the
 * view table, to its column.
 */
export class StoredColumnJoin {
  /** The discovery the join read. */
  readonly installed: InstalledResourcesNode;
  /** The joined expressions by the structural key of each expression. */
  readonly expressions: ReadonlyMap<string, JoinedExpression>;
  /**
   * The joined columns by the name of the internal row scalar of the
   * substituted spec that reads each one, which is the column's name.
   */
  readonly columns: ReadonlyMap<string, JoinedStoredColumn>;
  /**
   * The joined expressions, each read as the internal row scalar of its
   * column, which a level reads wherever it writes them
   * (`LevelTableReplacement.expressions`). The references of each are the
   * names of the declared expression, which are names of the view table.
   */
  readonly levelExpressions: ScalarExpressions;

  constructor(
    installed: InstalledResourcesNode,
    expressions: ReadonlyMap<string, JoinedExpression>,
  ) {
    this.installed = installed;
    this.expressions = expressions;
    const columns = new Map<string, JoinedStoredColumn>();
    const byKey = new Map<string, ScalarExpression>();
    const kinds = new Set<QueryNode['kind']>();
    for (const [key, { stored, names, kind }] of expressions) {
      const { name } = stored.column;
      if (!columns.has(name)) {
        columns.set(name, stored);
      }
      byKey.set(key, new ScalarExpression(name, names));
      kinds.add(kind);
    }
    this.columns = columns;
    this.levelExpressions = new ScalarExpressions(byKey, kinds);
  }
}

/** The `column` declarations reachable from `table`, enabled and disabled. */
export function declaredColumns(
  table: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
): readonly ResourceNode[] {
  const reachable = reachableBindings(table.viewRelation);
  return reachable.every(isColumn) ? reachable : reachable.filter(isColumn);
}

function isColumn(resource: ResourceNode): boolean {
  return 'column' in resource.entry.resource;
}

/** Returns the key of a declaration's stored column; see `DBResourceDriver.columnKey`. */
export type DeclaredColumnKey = DBResourceDriver['columnKey'];

/**
 * The join of the `column` declarations `declared`, reachable from `table`,
 * with the installed columns of `installed`.
 *
 * An enabled declaration reads the installed column filed under its key
 * (`ResourceNode.columnKey` with `columnKey`). A column created by another
 * declaration or the exporter can serve when it has the same expression.
 * If the filed column is unusable, the declaration reads its owned column
 * only when the ledger records an expression with the same key
 * (`StoredColumnOwner.expression`). This permits catalog spelling changes.
 * A declaration without a key reads no column. The column must be exact,
 * substitutable and not retired, and its name must not be a scalar of `table`.
 * The declaration's expression must not be a bare name,
 * and each name the expression references must resolve to the same scalar
 * node in `table` as in the declaring table, or to a physical column in
 * both. Each declaration lies on `table`'s chain (`reachableBindings`), so
 * `table` is the declaring table or derives from it, and holds the declaring
 * table's predicates.
 *
 * A column installed as `if(condition, branch, default)` whose branch keeps
 * the column's type (`InstalledColumn.scoped`) also stores the branch for
 * every row where the condition holds. The join maps the branch as well
 * when the condition is a conjunct of the declaring table's predicates and
 * no other joined expression has the branch's key.
 */
export function storedColumnJoin(
  table: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
  declared: readonly ResourceNode[],
  installed: InstalledResourcesNode,
  columnKey: DeclaredColumnKey,
): StoredColumnJoin {
  const usable = (column: InstalledColumn | undefined): column is InstalledColumn =>
    column !== undefined &&
    column.exact &&
    column.substitutable &&
    !column.retired &&
    !table.scalars.has(column.name);
  const { columns } = installed.body;
  const owned = new Map<string, InstalledColumn>();
  for (const column of columns.values()) {
    if (column.owner !== null && usable(column)) {
      owned.set(column.owner.declaration, column);
    }
  }
  const dialect = table.viewRelation.dialect.query;
  const expressions = new Map<string, JoinedExpression>();
  const branches: { key: string; joined: JoinedExpression }[] = [];
  for (const declaration of declared) {
    const { resource } = declaration.entry;
    if (!declaration.enabled || !('column' in resource)) {
      continue;
    }
    const key = declaration.columnKey(columnKey);
    if (key === null) {
      continue;
    }
    const filed = columns.get(key);
    const own = owned.get(declaration.ref);
    const column = usable(filed)
      ? filed
      : own !== undefined && recordsKey(own, key, dialect)
        ? own
        : undefined;
    if (column === undefined) {
      continue;
    }
    const expression = dialect.parseExpressionOrRaw(q.uncached, resource.column.expression);
    const read = NodeRead.of(expression);
    const names = levelNames(expression, dialect.context);
    if (read.is('identifier') || !resolvesAlike(names, table, declaration)) {
      continue;
    }
    const stored = { column, declaration };
    if (!expressions.has(read.structuralKey)) {
      expressions.set(read.structuralKey, { stored, names, kind: read.view().node.kind });
    }
    const branch = column.scoped === null ? undefined : scopedBranch(read, declaration, dialect);
    // The branch's names are names of the whole expression, which resolve alike.
    const branchNames =
      branch === undefined ? undefined : levelNames(branch.expression, dialect.context);
    if (branch !== undefined && branchNames !== undefined) {
      branches.push({
        key: branch.key,
        joined: { stored, names: branchNames, kind: branch.kind },
      });
    }
  }
  for (const { key, joined } of branches) {
    if (!expressions.has(key)) {
      expressions.set(key, joined);
    }
  }
  return new StoredColumnJoin(installed, expressions);
}

/** Whether the owner of `column` records a stored expression of the definition key `key`. */
function recordsKey(column: InstalledColumn, key: string, catalogs: QueryCatalogs): boolean {
  return column.owner !== null && definitionKey(column.owner.expression, catalogs) === key;
}

/**
 * Whether each of `names` reads the same value in `table` as in the table
 * that `declaration` binds to: the same lowered scalar node, or no scalar in
 * either. `undefined` names, of text the dialect cannot read, resolve alike
 * in no table.
 */
function resolvesAlike(
  names: ReadonlySet<string> | undefined,
  table: ParameterizedViewRelationNode<ViewExpressionScalarNode>,
  declaration: ResourceNode,
): names is ReadonlySet<string> {
  if (names === undefined) {
    return false;
  }
  const declaring = declaration.viewRelation.lower();
  for (const name of names) {
    if (table.scalars.get(name) !== declaring.get(name)) {
      return false;
    }
  }
  return true;
}

/**
 * The branch of the declared `if(condition, branch, default)` expression
 * `read`, with its structural key, when the condition is a conjunct of the
 * predicates of the table that `declaration` binds to. `undefined` for any
 * other expression or condition.
 */
function scopedBranch(
  read: NodeRead<QueryExpressionNode>,
  declaration: ResourceNode,
  dialect: QueryDialect,
): { key: string; expression: QueryExpressionNode; kind: QueryNode['kind'] } | undefined {
  const node = read.view();
  if (!node.is('case') || node.optional('operand') !== undefined) {
    return undefined;
  }
  const { branches } = node.node.body;
  if (branches.length !== 1) {
    return undefined;
  }
  const { when, then } = branches[0]!;
  const condition = NodeRead.of(when, node.environment).structuralKey;
  const holds = declaration.viewRelation.where.some((predicate) =>
    conjunctsOf(QueryNodeBase.parseThrough(predicate, dialect.context)).some(
      (conjunct) => conjunct.structuralKey === condition,
    ),
  );
  if (!holds) {
    return undefined;
  }
  const branch = NodeRead.of(then, node.environment);
  return branch.is('identifier')
    ? undefined
    : { key: branch.structuralKey, expression: branch.wrapped(), kind: branch.view().node.kind };
}
