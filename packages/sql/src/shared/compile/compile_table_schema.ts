import type { QueryDialect } from '../query_dialect.ts';
import type { QueryNode, QueryRelationNode, QueryWithEntryNode } from '../query_node.ts';
import { q } from '../query_node.ts';
import type { AssemblyScalar } from './assembly.ts';
import { sourceItems, tableRelation } from './assembly.ts';
import type { CompileOptions } from './compile_query.ts';
import { compileRelationLevels } from './compile_query.ts';
import { entryReferences, findReachableExpressions } from './reachability.ts';
import type { ViewScalarSpec, ViewSpec } from './view_spec.ts';
import { scalarWithEntries } from './with_entries.ts';

/** What a view alias reads: its physical table, and its relation when authored; an alias the view does not describe is its own table. */
function sourceProjection(
  spec: ViewSpec,
  tableName: string,
): { table: string; relation?: QueryRelationNode } {
  const table = spec.tables.get(tableName);
  return {
    table: table?.table ?? tableName,
    ...(table?.relation !== undefined ? { relation: table.relation } : {}),
  };
}

/** {@link sourceProjection} with the relation's nested levels compiled, so a render of it declares what they read. */
function compiledProjection(
  spec: ViewSpec,
  tableName: string,
  dialect: QueryDialect,
  options: Pick<CompileOptions, 'levels'>,
): { table: string; relation?: QueryRelationNode } {
  const { table, relation } = sourceProjection(spec, tableName);
  return {
    table,
    ...(relation !== undefined
      ? { relation: compileRelationLevels(relation, dialect, options, tableName, null) }
      : {}),
  };
}

/** Returns the non-internal row scalars exposed by a view table. */
function schemaScalars(spec: ViewSpec, tableName: string): Array<[string, ViewScalarSpec]> {
  const table = spec.tables.get(tableName);
  if (table === undefined) {
    return [];
  }
  return [...table.scalars].filter(([, scalar]) => !scalar.internal);
}

/**
 * Returns the physical table, its relation when authored with its nested
 * levels compiled, its declared columns when the view declares the table,
 * and the scalar names exposed by a view table. The relation renders on its
 * own as a `FROM`, which is what the column probe describes.
 */
export function tableSchemaShape(
  spec: ViewSpec,
  tableName: string,
  dialect: QueryDialect,
  options: Pick<CompileOptions, 'levels'> = {},
): {
  table: string;
  relation?: QueryRelationNode;
  declaredColumns?: ReadonlyMap<string, string>;
  scalarNames: string[];
} {
  const declaredColumns = spec.tables.get(tableName)?.declaredColumns;
  return {
    ...compiledProjection(spec, tableName, dialect, options),
    ...(declaredColumns !== undefined ? { declaredColumns } : {}),
    scalarNames: schemaScalars(spec, tableName).map(([name]) => name),
  };
}

/**
 * Builds a query that selects the physical columns and row scalars exposed by
 * a view table. A declared table selects each declared column that no
 * exposed scalar replaces by name.
 */
export function compileTableSchemaQuery(
  spec: ViewSpec,
  tableName: string,
  dialect: QueryDialect,
  options: Pick<CompileOptions, 'levels'> = {},
): QueryNode {
  const { table, relation } = compiledProjection(spec, tableName, dialect, options);
  const scalars = schemaScalars(spec, tableName);
  const projection = q.uncached.select({
    items: [
      ...sourceItems(
        spec.build,
        undefined,
        spec.tables.get(tableName)?.declaredColumns,
        scalars.map(([name]) => ({ name })),
      ),
      ...scalars.map(([, scalar]) => scalar.item),
    ],
    // An alias the view does not describe is its own table.
    from: relation ?? spec.tables.get(tableName)?.physical ?? tableRelation(spec.build, table),
  });
  const candidates: AssemblyScalar[] = [...spec.scalars].map(
    ([name, { body, references, entry }]) => ({ name, body, references, entry }),
  );
  if (candidates.length === 0) {
    return projection;
  }
  const keep = findReachableExpressions(entryReferences(projection, dialect), candidates);
  const entries: QueryWithEntryNode[] = scalarWithEntries(spec.build, candidates, keep);
  return entries.length === 0
    ? projection
    : q.uncached.select({ ...projection.body, with: { entries } });
}
