import type { ClickHouseIdentifier, ClickHouseNode, ClickHouseQueryParameter } from './ast.ts';
import { identifierName } from './text.ts';
import { walk } from './traverse.ts';

/**
 * Collect table, column, function, and parameter references from a query tree.
 * Names bound by `WITH` and relation aliases are reported separately.
 *
 * @module
 */

interface TableReference {
  name: string;
  /** The database qualifier, when the name was written as `db.table`. */
  database?: string;
}

interface ColumnReference {
  name: string;
  /** The qualifier as written: a table, an alias, or the head of a nested path. */
  qualifier?: string;
}

export interface QueryFacts {
  /** Tables read by name, CTE names excluded, in first-use order. */
  tables: TableReference[];
  /** Table functions read through: `numbers`, `remote`, `view`. */
  tableFunctions: string[];
  /** Column references, deduplicated on qualifier and name. Lambda parameters are excluded. */
  columns: ColumnReference[];
  /** Called function names, aggregates included, deduplicated. */
  functions: string[];
  /** `{name:Type}` parameters, deduplicated on name and type. */
  parameters: ClickHouseQueryParameter[];
  /** Names bound by `WITH`: CTEs and scalar bindings. */
  cteNames: string[];
  /** Aliases given to relations in `FROM` and joins. */
  relationAliases: string[];
  /** Whether a `*`, `t.*` or `COLUMNS(…)` selects columns by name anywhere. */
  selectsDynamicColumns: boolean;
}

/** Collect {@link QueryFacts} for a tree. */
export function facts(root: ClickHouseNode): QueryFacts {
  const tables: TableReference[] = [];
  const tableKeys = new Set<string>();
  const tableFunctions = new Set<string>();
  const columns: ColumnReference[] = [];
  const columnKeys = new Set<string>();
  const functions = new Set<string>();
  const parameters: ClickHouseQueryParameter[] = [];
  const parameterKeys = new Set<string>();
  const cteNames = new Set<string>();
  const relationAliases = new Set<string>();
  let selectsDynamicColumns = false;

  const parameter = (param: ClickHouseQueryParameter): void => {
    const key = `${param.name}\u0000${param.type}`;
    if (!parameterKeys.has(key)) {
      parameterKeys.add(key);
      parameters.push(param);
    }
  };

  const identifierParameters = (identifier: ClickHouseIdentifier): void => {
    for (const part of identifier.parts) {
      if (typeof part !== 'string') {
        parameter(part);
      }
    }
  };

  /** Names bound by lambdas enclosing the node being visited. */
  const lambdaParams: string[] = [];

  const visit = (node: ClickHouseNode): boolean | void => {
    if ('select' in node && node.select.with !== undefined) {
      for (const item of node.select.with.items) {
        cteNames.add('cte' in item ? item.cte.name : item.scalar.alias);
      }
    }
    if ('table' in node) {
      identifierParameters(node.table.name);
      const name = identifierName(node.table.name);
      if (name !== undefined && !tableKeys.has(name)) {
        tableKeys.add(name);
        const parts = node.table.name.parts as string[];
        tables.push(
          parts.length > 1
            ? { name: parts[parts.length - 1]!, database: parts.slice(0, -1).join('.') }
            : { name },
        );
      }
      if (node.table.alias !== undefined) {
        relationAliases.add(node.table.alias);
      }
      return;
    }
    if ('table_function' in node) {
      tableFunctions.add(node.table_function.name);
      if (node.table_function.alias !== undefined) {
        relationAliases.add(node.table_function.alias);
      }
      return;
    }
    if ('derived' in node && node.derived.alias !== undefined) {
      relationAliases.add(node.derived.alias);
      return;
    }
    if ('identifier' in node) {
      identifierParameters(node.identifier);
      const parts = node.identifier.parts;
      if (parts.every((part) => typeof part === 'string')) {
        const name = parts[parts.length - 1]!;
        const qualifier = parts.length > 1 ? parts.slice(0, -1).join('.') : undefined;
        if (!(qualifier === undefined && lambdaParams.includes(name))) {
          const key = `${qualifier ?? ''}\u0000${name}`;
          if (!columnKeys.has(key)) {
            columnKeys.add(key);
            columns.push(qualifier === undefined ? { name } : { name, qualifier });
          }
        }
      }
      return;
    }
    if ('param' in node) {
      parameter(node.param);
      return;
    }
    if ('call' in node) {
      functions.add(node.call.name);
      return;
    }
    if ('star' in node || 'columns' in node) {
      selectsDynamicColumns = true;
      if ('star' in node && node.star.qualifier !== undefined) {
        identifierParameters(node.star.qualifier);
      }
      return;
    }
    if ('lambda' in node) {
      lambdaParams.push(...node.lambda.params);
      walk(node.lambda.body, visit);
      lambdaParams.length -= node.lambda.params.length;
      return false;
    }
    return;
  };
  walk(root, visit);

  const cte = [...cteNames];
  return {
    tables: tables.filter((table) => table.database !== undefined || !cteNames.has(table.name)),
    tableFunctions: [...tableFunctions],
    columns,
    functions: [...functions],
    parameters,
    cteNames: cte,
    relationAliases: [...relationAliases],
    selectsDynamicColumns,
  };
}
