import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { quoteIdentifier } from '@noemata/clickhouse-sql/text.ts';
import type { TableDeclaration } from '@noemata/db/resources/table_declaration.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { q } from '@noemata/sql/query_node.ts';
import { QueryParseError } from '@noemata/sql/query_parse_error.ts';
import { ensureError } from '@noemata/std/error.ts';
import { isClickHouseServerError } from '../../clickhouse_errors.ts';
import { clickhouseColumnType } from '../clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from '../clickhouse_table_syntax.ts';
import type { ResourceSQL } from '../resources/resource_sql.ts';
import {
  defaultExpressionReads,
  defaultReadCycle,
  describeDefaultReadCycle,
} from './column_default_reads.ts';
import { isRetentionDuration } from './table_retention.ts';

/** A declared column in the forms `system.columns` reports for a table created from the declaration. */
export interface DeclaredColumnForm {
  name: string;
  type: string;
  /** The default expression, or `null` for a column that declares none. */
  default: string | null;
  /** The declared comment, or `null` for a column that declares none. */
  comment: string | null;
  /** The codec list, or `null` for a column that declares none. */
  codec: string | null;
  /** The declared columns that the default reads, in declaration order. Empty for a column without a default. */
  defaultReads: readonly string[];
}

/** A declared skip index in the forms `system.data_skipping_indices` reports. */
export interface DeclaredIndexForm {
  name: string;
  expression: string;
  type: string;
  /** The declared granularity, or `null` for an index that declares none. */
  granularity: number | null;
}

/**
 * The parts of a table declaration that ClickHouse rewrites, in the forms
 * the catalog reports for a table created from the declaration: `INT`
 * becomes `Int32`, `Delta` becomes `Delta(8)`, and `a+1` becomes `a + 1`.
 */
export interface DeclaredTableForms {
  /** The declared columns, in declaration order. */
  columns: readonly DeclaredColumnForm[];
  /**
   * The sort key items as `system.tables.sorting_key` reports them, or `null`
   * for a declaration without `order_by`.
   */
  sortingKey: readonly string[] | null;
  /** The partition key expression, or `null` for a declaration without `partition_by`. */
  partitionKey: string | null;
  indexes: readonly DeclaredIndexForm[];
}

/** The forms of a declaration, or why ClickHouse cannot create a table from it. */
export type DeclaredTableFormsResult = { forms: DeclaredTableForms } | { refused: string };

/** A setting or index name that needs no quoting. */
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

interface DescribedColumn {
  name: string;
  type: string;
  default_type: string;
  default_expression: string;
  codec_expression: string;
}

/**
 * Returns the catalog forms of each of `declarations`, in order. ClickHouse
 * rewrites the declared text itself: one `DESCRIBE` of the `null` table
 * function per declaration returns its column types, defaults, and codecs,
 * and one `formatQuerySingleLineOrNull` query returns every sort key item,
 * partition key, index expression, and index type. The reads run in
 * parallel and need no privilege on a table.
 *
 * A declaration is refused when a field does not have the syntax of its
 * kind, when its column defaults read each other in a cycle, or when
 * ClickHouse does not accept it. The planner renders statements from the
 * returned forms, so the check also covers a publication that skips
 * validation.
 */
export async function readDeclaredTableForms(
  sql: ResourceSQL,
  declarations: readonly TableDeclaration[],
  signal: AbortSignal,
): Promise<DeclaredTableFormsResult[]> {
  const checked = declarations.map((declaration) => ({
    declaration,
    syntax: checkSyntax(declaration),
  }));
  const accepted = checked.flatMap(({ declaration, syntax }) =>
    'refused' in syntax ? [] : [{ declaration, defaultReads: syntax.defaultReads }],
  );
  const expressions = [
    ...new Set(accepted.flatMap(({ declaration }) => formattedTexts(declaration))),
  ];
  const [formatted, described] = await Promise.all([
    expressions.length === 0
      ? []
      : sql.query<{ expression: string; formatted: string | null }>(
          `SELECT expression, formatQuerySingleLineOrNull(concat('SELECT ', expression)) AS formatted
FROM (SELECT arrayJoin({expressions:Array(String)}) AS expression)`,
          { expressions },
          signal,
        ),
    Promise.all(
      accepted.map(({ declaration, defaultReads }) =>
        describeColumns(sql, declaration, defaultReads, signal),
      ),
    ),
  ]);
  const formats = new Map(
    formatted.map((row) => [
      row.expression,
      row.formatted === null ? null : row.formatted.slice('SELECT '.length),
    ]),
  );
  const columnsOf = new Map(accepted.map(({ declaration }, i) => [declaration, described[i]!]));
  return checked.map(({ declaration, syntax }): DeclaredTableFormsResult => {
    if ('refused' in syntax) {
      return syntax;
    }
    const columns = columnsOf.get(declaration)!;
    if ('refused' in columns) {
      return columns;
    }
    const unformatted = formattedTexts(declaration).find((text) => formats.get(text) === null);
    if (unformatted !== undefined) {
      return { refused: `ClickHouse does not parse \`${unformatted}\`.` };
    }
    const form = (text: string): string => formats.get(text)!;
    return {
      forms: {
        columns: columns.columns,
        sortingKey: declaration.order_by?.map(form) ?? null,
        partitionKey:
          declaration.partition_by === undefined ? null : form(declaration.partition_by),
        indexes: Object.entries(declaration.indexes ?? {}).map(([name, index]) => ({
          name,
          expression: form(index.expression),
          type: form(index.type),
          granularity: index.granularity ?? null,
        })),
      },
    };
  });
}

/** The declared texts that one `formatQuerySingleLineOrNull` call rewrites: the key expressions and the index types. */
function formattedTexts(declaration: TableDeclaration): string[] {
  return [
    ...(declaration.order_by ?? []),
    ...(declaration.partition_by === undefined ? [] : [declaration.partition_by]),
    ...Object.values(declaration.indexes ?? {}).flatMap(({ expression, type }) => [
      expression,
      type,
    ]),
  ];
}

/** The declared columns that the default of each column with a default reads, by column name. */
type DeclaredDefaultReads = ReadonlyMap<string, readonly string[]>;

/**
 * Returns the columns that each column default of `declaration` reads, or
 * why the declaration is refused: a field does not have the syntax of its
 * kind, as `noemata validate` checks it, or the column defaults read each
 * other in a cycle.
 */
function checkSyntax(
  declaration: TableDeclaration,
): { defaultReads: DeclaredDefaultReads } | { refused: string } {
  const refused = syntaxRefusal(declaration);
  if (refused !== null) {
    return { refused };
  }
  const declared = Object.keys(declaration.columns);
  const defaultReads = new Map<string, readonly string[]>();
  for (const [name, column] of Object.entries(declaration.columns)) {
    if (column.default === undefined) {
      continue;
    }
    const reads = defaultExpressionReads(column.default);
    if ('unread' in reads) {
      return {
        refused:
          reads.unread === 'syntax'
            ? `the default \`${column.default}\` of column "${name}" does not parse as one SQL expression.`
            : `the default \`${column.default}\` of column "${name}" reads a qualified name, a subquery, \`*\`, or a named window.`,
      };
    }
    defaultReads.set(
      name,
      declared.filter((other) => reads.names.has(other)),
    );
  }
  const cycle = defaultReadCycle(
    declared.map((name) => ({ name, defaultReads: defaultReads.get(name) ?? [] })),
  );
  if (cycle !== null) {
    return {
      refused: `the column defaults form a cycle: ${describeDefaultReadCycle(cycle)}. ClickHouse does not accept such defaults.`,
    };
  }
  return { defaultReads };
}

/**
 * Returns the first field of `declaration`, other than a column default,
 * that does not have the syntax of its kind, or `null`.
 */
function syntaxRefusal(declaration: TableDeclaration): string | null {
  for (const [name, column] of Object.entries(declaration.columns)) {
    const type = clickhouseColumnType(column.type);
    if (!type.ok) {
      return `the type \`${column.type}\` of column "${name}" does not parse as a column type: ${type.reason}.`;
    }
    const codec = column.codec === undefined ? null : clickhouseColumnCodec(column.codec);
    if (codec !== null && !codec.ok) {
      return `the codec \`${column.codec}\` of column "${name}" does not parse as a codec list: ${codec.reason}.`;
    }
  }
  for (const [name, index] of Object.entries(declaration.indexes ?? {})) {
    if (!NAME.test(name)) {
      return `"${name}" is not an index name.`;
    }
    const type = clickhouseIndexType(index.type);
    if (!type.ok) {
      return `the type \`${index.type}\` of index "${name}" does not parse as an index type: ${type.reason}.`;
    }
  }
  const setting = Object.keys(declaration.settings ?? {}).find((name) => !NAME.test(name));
  if (setting !== undefined) {
    return `"${setting}" is not a setting name.`;
  }
  const { retention } = declaration;
  if (retention !== undefined && !isRetentionDuration(retention.keep)) {
    return `the retention \`${retention.keep}\` is not a duration such as \`7d\`.`;
  }
  const expression = keyExpressions(declaration).find((text) => !isOneExpression(text));
  return expression === undefined
    ? null
    : `\`${expression}\` does not parse as one SQL expression.`;
}

/** The declared sort key items, partition key, and index expressions. */
function keyExpressions(declaration: TableDeclaration): string[] {
  return [
    ...(declaration.order_by ?? []),
    ...(declaration.partition_by === undefined ? [] : [declaration.partition_by]),
    ...Object.values(declaration.indexes ?? {}).map(({ expression }) => expression),
  ];
}

function isOneExpression(sql: string): boolean {
  try {
    const node = clickhouseDialect.parseExpressionOrThrow(q.uncached, sql);
    return !NodeRead.of(node).view().is('syntax');
  } catch (error) {
    if (!QueryParseError.is(error)) {
      throw error;
    }
    return false;
  }
}

/**
 * Describes the columns of `declaration` with the `null` table function,
 * which reads a column list as `CREATE TABLE` does and touches no table.
 */
async function describeColumns(
  sql: ResourceSQL,
  declaration: TableDeclaration,
  defaultReads: DeclaredDefaultReads,
  signal: AbortSignal,
): Promise<{ columns: DeclaredColumnForm[] } | { refused: string }> {
  const declared = Object.entries(declaration.columns);
  const structure = declared
    .map(
      ([name, column]) =>
        `${quoteIdentifier(name)} ${column.type}` +
        (column.default === undefined ? '' : ` DEFAULT ${column.default}`) +
        (column.codec === undefined ? '' : ` CODEC(${column.codec})`),
    )
    .join(', ');
  let rows: DescribedColumn[];
  try {
    rows = await sql.query<DescribedColumn>(
      'DESCRIBE TABLE null({structure:String})',
      { structure },
      signal,
    );
  } catch (error) {
    if (!isClickHouseServerError(error)) {
      throw error;
    }
    return {
      refused: `ClickHouse does not accept the declared columns: ${ensureError(error).message}`,
    };
  }
  if (rows.length !== declared.length || rows.some((row, i) => row.name !== declared[i]![0])) {
    return {
      refused: `ClickHouse reads the declared columns as ${rows.map(({ name }) => `"${name}"`).join(', ')}.`,
    };
  }
  return {
    columns: rows.map((row, i) => {
      const [name, column] = declared[i]!;
      return {
        name,
        type: row.type,
        default: column.default === undefined ? null : row.default_expression,
        comment: column.comment ?? null,
        codec: column.codec === undefined ? null : row.codec_expression,
        defaultReads: defaultReads.get(name) ?? [],
      };
    }),
  };
}
