import { quoteIdentifier, quoteString } from '@noemata/clickhouse-sql/text.ts';
import type { TableDeclaration, TableEngine } from '@noemata/db/resources/table_declaration.ts';
import { quoteTable } from '../resources/resource_ledger.ts';
import type { ResourceStatement } from '../resources/resource_steps.ts';
import type {
  DeclaredColumnForm,
  DeclaredIndexForm,
  DeclaredTableForms,
} from './declared_table_forms.ts';
import { renderRetention, retentionRules } from './table_retention.ts';
import { tableOwnerComment } from './table_owner.ts';

/** The name and arguments of a declared engine, as ClickHouse names a table that is not replicated. */
export function declaredEngine(engine: TableEngine): { name: string; arguments: string[] } {
  if ('merge_tree' in engine) {
    return { name: 'MergeTree', arguments: [] };
  }
  const { version, is_deleted } = engine.replacing_merge_tree;
  return {
    name: 'ReplacingMergeTree',
    arguments: [version, is_deleted].filter((column) => column !== undefined),
  };
}

/** Renders an engine name with its column arguments for a `CREATE TABLE` statement. */
function renderEngine(name: string, args: readonly string[]): string {
  return args.length === 0 ? name : `${name}(${args.map(quoteIdentifier).join(', ')})`;
}

function columnDefinition(column: DeclaredColumnForm): string {
  return (
    `${quoteIdentifier(column.name)} ${column.type}` +
    (column.default === null ? '' : ` DEFAULT ${column.default}`) +
    (column.comment === null ? '' : ` COMMENT ${quoteString(column.comment)}`) +
    (column.codec === null ? '' : ` CODEC(${column.codec})`)
  );
}

function indexDefinition(index: DeclaredIndexForm): string {
  return (
    `${index.name} ${index.expression} TYPE ${index.type}` +
    (index.granularity === null ? '' : ` GRANULARITY ${index.granularity}`)
  );
}

export interface CreateTableOptions {
  /** The table as `<database>.<name>`. */
  table: string;
  declaration: TableDeclaration;
  /** The declared engine, which a managed declaration requires. */
  engine: TableEngine;
  forms: DeclaredTableForms;
  /** The sort key items of `forms`, which a managed declaration requires. */
  sortingKey: readonly string[];
  /** The deployment that becomes the table's owner. */
  deployment: string;
  /**
   * Whether the table's database has the `Replicated` engine. The statement
   * then names the `Replicated` variant of the declared engine, because the
   * database replicates the statement and a plain `MergeTree` table would
   * keep separate rows on each replica.
   */
  replicated: boolean;
}

/**
 * Builds the statement that creates a declared table with the owner comment
 * of `options.deployment`. The comment is part of the statement, so an
 * interrupted creation leaves no table or an owned table.
 */
export function createTableStatement(options: CreateTableOptions): ResourceStatement {
  const { table, declaration, forms, sortingKey } = options;
  const engine = declaredEngine(options.engine);
  const settings = Object.entries(declaration.settings ?? {}).map(
    ([name, value]) => `${name} = ${typeof value === 'number' ? value : quoteString(value)}`,
  );
  const lines = [
    `CREATE TABLE ${quoteTable(table)}`,
    '(',
    [
      ...forms.columns.map(columnDefinition),
      ...forms.indexes.map((i) => `INDEX ${indexDefinition(i)}`),
    ]
      .map((definition) => `    ${definition}`)
      .join(',\n'),
    ')',
    `ENGINE = ${renderEngine(`${options.replicated ? 'Replicated' : ''}${engine.name}`, engine.arguments)}`,
    ...(forms.partitionKey === null ? [] : [`PARTITION BY ${forms.partitionKey}`]),
    `ORDER BY ${sortingKey.length === 1 ? sortingKey[0]! : `(${sortingKey.join(', ')})`}`,
    ...(declaration.retention === undefined
      ? []
      : [`TTL ${renderRetention(retentionRules(declaration.retention))}`]),
    ...(settings.length === 0 ? [] : [`SETTINGS ${settings.join(', ')}`]),
    `COMMENT ${quoteString(tableOwnerComment(options.deployment))}`,
  ];
  return {
    sql: lines.join('\n'),
    description: `Create the table ${table}, owned by the deployment "${options.deployment}"`,
    grants: [{ privilege: 'CREATE TABLE', table }],
  };
}

/** Builds the statement that adds `column` to `table`. Existing rows read its default. */
export function addColumnStatement(table: string, column: DeclaredColumnForm): ResourceStatement {
  return {
    sql: `ALTER TABLE ${quoteTable(table)} ADD COLUMN ${columnDefinition(column)}`,
    description: `Add the column "${column.name}" ${column.type} to ${table}`,
    grants: [{ privilege: 'ALTER ADD COLUMN', table }],
  };
}

/**
 * Builds the statement that sets the default of the column `name` to
 * `expression`. `previous` is the default the catalog reports, or `null` for
 * a column without one.
 */
export function columnDefaultStatement(
  table: string,
  name: string,
  expression: string,
  previous: string | null,
): ResourceStatement {
  return {
    sql: `ALTER TABLE ${quoteTable(table)} MODIFY COLUMN ${quoteIdentifier(name)} DEFAULT ${expression}`,
    description:
      previous === null
        ? `Set the default of "${name}" on ${table} to \`${expression}\``
        : `Change the default of "${name}" on ${table} from \`${previous}\` to \`${expression}\``,
    grants: [{ privilege: 'ALTER MODIFY COLUMN', table }],
  };
}

/** Builds the statement that sets the comment of the column `name` to the declared `comment`. */
export function columnCommentStatement(
  table: string,
  name: string,
  comment: string,
): ResourceStatement {
  return {
    sql: `ALTER TABLE ${quoteTable(table)} COMMENT COLUMN ${quoteIdentifier(name)} ${quoteString(comment)}`,
    description: `Set the comment of "${name}" on ${table}`,
    grants: [{ privilege: 'ALTER COMMENT COLUMN', table }],
  };
}

/**
 * Builds the statement that adds `index` to `table`. ClickHouse builds the
 * index for parts written afterwards; the statement does not write existing
 * parts.
 */
export function addIndexStatement(table: string, index: DeclaredIndexForm): ResourceStatement {
  return {
    sql: `ALTER TABLE ${quoteTable(table)} ADD INDEX ${indexDefinition(index)}`,
    description: `Add the index ${index.name} to ${table}, for parts written from now on`,
    grants: [{ privilege: 'ALTER ADD INDEX', table }],
  };
}

/**
 * Builds the statement that sets the `TTL` clause of `table` to `ttl`.
 * `previous` is the clause the catalog reports, or `null` for a table
 * without one. ClickHouse applies a changed clause to existing parts in the
 * background, and the statement does not wait for that work.
 */
export function retentionStatement(
  table: string,
  ttl: string,
  previous: string | null,
): ResourceStatement {
  return {
    sql: `ALTER TABLE ${quoteTable(table)} MODIFY TTL ${ttl}`,
    description:
      previous === null
        ? `Set the retention of ${table} to \`${ttl}\``
        : `Change the retention of ${table} from \`${previous}\` to \`${ttl}\``,
    grants: [{ privilege: 'ALTER MODIFY TTL', table }],
  };
}

/** Builds the statement that records `deployment` as the owner of `table` in its comment. */
export function ownTableStatement(table: string, deployment: string): ResourceStatement {
  return {
    sql: `ALTER TABLE ${quoteTable(table)} MODIFY COMMENT ${quoteString(tableOwnerComment(deployment))}`,
    description: `Record the deployment "${deployment}" as the owner of ${table}`,
    grants: [{ privilege: 'ALTER MODIFY COMMENT', table }],
  };
}

/** Builds the statement that clears the owner comment of `table`. */
export function releaseTableStatement(table: string): ResourceStatement {
  return {
    sql: `ALTER TABLE ${quoteTable(table)} MODIFY COMMENT ''`,
    description: `Clear the owner comment of ${table}`,
    grants: [{ privilege: 'ALTER MODIFY COMMENT', table }],
  };
}
