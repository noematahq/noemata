import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { tableSpec } from '@noemata/frames/shared/db/build_view_spec.ts';
import {
  DefinitionKeys,
  inlinePlaceholders,
  measureNames,
} from '@noemata/frames/shared/db/resources/definition_keys.ts';
import type { ParameterizedViewRelationNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import { recordValues, type PlaceholderValues } from '@noemata/sql/compile/placeholder_values.ts';
import type { ViewTableSpec } from '@noemata/sql/compile/view_spec.ts';

/**
 * Builds definition keys from the compiled table spec with the values of
 * `parameters` bound to its placeholders. Measure names remain available when
 * lowering removes them from `spec`.
 */
export function tableDefinitionKeys(
  table: ParameterizedViewRelationNode,
  spec: ViewTableSpec,
  parameters: PlaceholderValues,
): DefinitionKeys {
  return DefinitionKeys.ofSpec(
    table.cached,
    spec,
    measureNames(table),
    clickhouseDialect,
    inlinePlaceholders(parameters, clickhouseDialect),
  );
}

/**
 * Builds the query compiler's spec for a view table outside compilation.
 * Returns the compilation error when the table cannot be compiled.
 */
export function declaredTableSpec(
  table: ParameterizedViewRelationNode,
): ViewTableSpec | { refused: string } {
  try {
    return tableSpec(table.cached, table.table, table.lower(), clickhouseDialect);
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) };
  }
}

/** A view table's compiled spec and the definition keys that expand its names. */
export interface ExpandedTable {
  spec: ViewTableSpec;
  keys: DefinitionKeys;
}

/** A resource table's compiled spec and definition keys, or why the table does not compile. */
export type DeclaredTableKeys = ExpandedTable | { refused: string };

/** The driver facts of a relation: its keys once {@link declaredTableKeys} computed them. */
interface DeclaredTableFacts {
  keys?: DeclaredTableKeys;
}

function noFacts(): DeclaredTableFacts {
  return {};
}

/**
 * Returns the compiled spec and definition keys for a view table outside
 * compilation. The table's route values are bound, and the table keeps the
 * result as its driver facts for the declarations that reference it.
 */
export function declaredTableKeys(table: ParameterizedViewRelationNode): DeclaredTableKeys {
  const facts = table.driverFacts<DeclaredTableFacts>(noFacts);
  if (facts.keys === undefined) {
    const spec = declaredTableSpec(table);
    facts.keys =
      'refused' in spec
        ? spec
        : { spec, keys: tableDefinitionKeys(table, spec, recordValues(table.values)) };
  }
  return facts.keys;
}
