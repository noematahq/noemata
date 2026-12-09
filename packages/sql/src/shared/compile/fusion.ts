import { NodeRead } from '../node_read.ts';
import type { QueryDialect } from '../query_dialect.ts';
import type { QueryNode, QuerySelectNode } from '../query_node.ts';
import { q } from '../query_node.ts';
import { SELECT_STAR } from '../query_literals.ts';
import type { Assembly, AssemblyScalar, TableProjection } from './assembly.ts';
import { projectionRelation } from './assembly.ts';
import { withEntry } from './view_spec.ts';
import { AliasShadowsCommonExpressionError } from './compile_errors.ts';
import { withEntryNamesIn } from './levels.ts';
import { and } from './narrowing.ts';
import { entryReferences, findReachableExpressions } from './reachability.ts';
import { outputAliases, soleFromTable, userSelectRead } from './user_query.ts';

/**
 * Fuses the query with the view prelude when their names and scopes permit
 * it. A query read inside an invocation is fused inside invocations of the
 * entered templates, so it keeps its slot values (see `NodeRead.wrapped`).
 */
export function fuse(assembly: Assembly, dialect: QueryDialect): Assembly {
  const select = userSelectRead(NodeRead.from(assembly.body));
  if (select === undefined) {
    return assembly;
  }
  // Moving a WITH binding into the SELECT scope can change source-column ownership.
  if (
    assembly.cses.some((entry) => assembly.keep.has(entry.name)) &&
    assembly.tables.some((table) => assembly.keep.has(table.name) && table.columns === undefined)
  ) {
    return assembly;
  }
  const tableNames = new Set(assembly.tables.map((projection) => projection.name));
  const sole = soleFromTable(select, tableNames);

  const passthrough = sole === undefined ? undefined : passthroughBody(select, assembly, sole);
  if (passthrough !== undefined) {
    return {
      ...assembly,
      body: passthrough,
      tables: [],
      keep: findReachableExpressions(entryReferences(passthrough, dialect), assembly.cses),
      inline: true,
    };
  }

  if (select.node.body.with !== undefined && !hoistable(select, assembly)) {
    return assembly;
  }

  const aliases = outputAliases(select);
  for (const entry of assembly.cses) {
    if (aliases.has(entry.name)) {
      throw new AliasShadowsCommonExpressionError(entry.name);
    }
  }

  const collapsed = sole === undefined ? undefined : collapsible(assembly, sole, aliases);
  if (collapsed === undefined) {
    return { ...assembly, inline: true };
  }
  const lifted: AssemblyScalar[] = collapsed.scalars.map(({ name, body, references }) => ({
    name,
    body,
    references,
    entry: withEntry(assembly.build, name, body),
  }));
  const from =
    collapsed.name === collapsed.table && collapsed.relation === undefined
      ? select.node.body.from
      : projectionRelation(collapsed);
  const where = and(assembly.build, collapsed.where, select.optional('where')?.wrapped());
  // The other clauses hold the prepared body's nodes, which read their slots in this environment.
  const body = q.uncached.select({
    ...select.node.body,
    ...(from !== undefined ? { from } : {}),
    ...(where !== undefined ? { where } : {}),
  });
  return {
    ...assembly,
    body: select.environment.wrap(body),
    cses: [...assembly.cses, ...lifted],
    tables: assembly.tables.filter((projection) => projection !== collapsed),
    inline: true,
  };
}

/**
 * Builds a bare `SELECT *` over a view table with the user's filters and row
 * limits, inside invocations of the templates `select` is read in. Returns
 * `undefined` for a declared table: its CTE projects the declared columns, and
 * the user's filters read those.
 */
function passthroughBody(
  select: NodeRead<QuerySelectNode>,
  assembly: Assembly,
  table: string,
): QueryNode | undefined {
  const items = select.list('items');
  const [item] = items;
  const bareStar =
    items.length === 1 && item !== undefined && item.is('select_star') && !item.has('qualifier');
  if (
    !bareStar ||
    select.has('quantifier') ||
    select.has('group_by') ||
    select.has('having') ||
    select.has('named_windows')
  ) {
    return undefined;
  }
  const projection = assembly.tables.find((candidate) => candidate.name === table);
  if (projection === undefined || projection.declaredColumns !== undefined) {
    return undefined;
  }
  const where = and(assembly.build, projection.where, select.optional('where')?.wrapped());
  const body = select.node.body;
  // The row limits hold the prepared body's nodes, which read their slots in this environment.
  return select.environment.wrap(
    q.uncached.select({
      items: [SELECT_STAR, ...projection.scalars.map((scalar) => scalar.item)],
      from: projectionRelation(projection),
      ...(where !== undefined ? { where } : {}),
      ...(select.has('order_by') ? { order_by: body.order_by } : {}),
      ...(select.has('fetch') ? { fetch: body.fetch } : {}),
      ...(select.has('offset') ? { offset: body.offset } : {}),
      ...(select.has('context') ? { context: body.context } : {}),
    }),
  );
}

/** Returns whether the select's `WITH` entries can be hoisted beside the view entries. */
function hoistable(select: NodeRead<QuerySelectNode>, assembly: Assembly): boolean {
  const own = select.node.body.with!;
  if (own.recursive || select.readList(own.entries).length === 0) {
    return false;
  }
  const occupied = new Set<string>();
  for (const entry of assembly.cses) {
    if (assembly.keep.has(entry.name)) {
      occupied.add(entry.name);
    }
  }
  for (const projection of assembly.tables) {
    if (assembly.keep.has(projection.name)) {
      occupied.add(projection.name);
      occupied.add(projection.table);
    }
  }
  return withEntryNamesIn(own, select.environment).every((name) => !occupied.has(name));
}

/**
 * Returns the sole table projection when its scalars can be lifted into the
 * select. A declared table whose required columns are unknown keeps its CTE,
 * which projects the declared columns.
 */
function collapsible(
  assembly: Assembly,
  table: string,
  aliases: ReadonlySet<string>,
): TableProjection | undefined {
  if (assembly.dynamic) {
    return undefined;
  }
  return assembly.tables.find(
    (projection) =>
      projection.name === table &&
      (projection.declaredColumns === undefined || projection.columns !== undefined) &&
      !projection.scalars.some(
        (scalar) =>
          aliases.has(scalar.name) ||
          assembly.hidden.has(scalar.name) ||
          (scalar.window && assembly.keep.has(scalar.name)),
      ),
  );
}
