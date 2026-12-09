import { escapePointerSegment } from '@noemata/cwd/json';
import { TABLE_NAME_PATTERN } from '@noemata/frames-schema/db/resources/table_declaration_schema.ts';
import { freeNames, levelReferences } from '@noemata/sql/compile/references.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import type { QueryBuilder, QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { QueryParseError } from '@noemata/sql/query_parse_error.ts';
import type { DocumentIssue } from '../../store/frame_store_errors.ts';
import type { ResourceChecks } from './check_resources.ts';
import { qualifiedResourceName } from './declared_resources.ts';
import type { ResolvedInlineView } from './inline_view.ts';
import { resourceIssue, type ResourceIssueKind } from './resource_issues.ts';
import { declaredTableName, type ResolvedTableDeclaration } from './table_declaration.ts';

/** The `table` and `inline_view` entries of one resources file. */
export interface HostedTableDeclarations {
  /** Workspace path of the resources file. */
  path: string;
  /** Document ID of the frame hosting the file. */
  frame: string;
  tableDeclarations: readonly ResolvedTableDeclaration[];
  inlineViews: readonly ResolvedInlineView[];
}

/**
 * Returns the issues of the `table` entries `declarations` of one resources
 * file, including disabled entries: a managed entry without `engine` or
 * `order_by`, an `is_deleted` without a `version`, an entry key that is not a
 * table name on an entry without `name`, and a `retention.column`, `version`,
 * or `is_deleted` that `columns` does not declare. `retention` is the
 * evaluated retention, and its issue points at `retention` when the entry
 * holds a resource expression there.
 *
 * With `checks`, also reports sort key items, partition keys, column
 * defaults, and index expressions that do not parse as one expression or read
 * an undeclared column. It reports column types, codec lists, and index types
 * that do not parse in the database's SQL. `build` contains the builders of
 * the file's document.
 */
export function tableDeclarationIssues(
  declarations: readonly ResolvedTableDeclaration[],
  build: QueryBuilder,
  checks: ResourceChecks | null,
): DocumentIssue[] {
  return declarations.flatMap((declaration) => declarationIssues(declaration, build, checks));
}

function declarationIssues(
  declaration: ResolvedTableDeclaration,
  build: QueryBuilder,
  checks: ResourceChecks | null,
): DocumentIssue[] {
  const { key, table } = declaration;
  const issues: DocumentIssue[] = [];
  const report = (
    kind: ResourceIssueKind,
    fields: ReadonlyArray<string | number>,
    reason: string,
  ): void => {
    issues.push(resourceIssue(kind, key, fieldPointer(declaration, ...fields), reason));
  };
  if (table.name === undefined && !TABLE_NAME_PATTERN.test(key)) {
    report(
      'resource_declaration',
      [],
      `the key "${key}" is not a table name. Declare the table's \`name\`.`,
    );
  }
  if (table.managed) {
    for (const field of ['engine', 'order_by'] as const) {
      if (table[field] === undefined) {
        report('resource_declaration', [], `a managed table requires \`${field}\`.`);
      }
    }
  }
  const declared = new Set(Object.keys(table.columns));
  const names: Array<{ name: string | undefined; fields: string[] }> = [];
  if (table.engine !== undefined && 'replacing_merge_tree' in table.engine) {
    const { version, is_deleted } = table.engine.replacing_merge_tree;
    names.push({ name: version, fields: ['engine', 'replacing_merge_tree', 'version'] });
    names.push({ name: is_deleted, fields: ['engine', 'replacing_merge_tree', 'is_deleted'] });
    if (is_deleted !== undefined && version === undefined) {
      report(
        'resource_declaration',
        ['engine', 'replacing_merge_tree', 'is_deleted'],
        '`is_deleted` requires `version`.',
      );
    }
  }
  const expiry = table.retention?.column;
  if (expiry !== undefined && !declared.has(expiry)) {
    if (declaration.retentionEvaluated) {
      report(
        'resource_reference',
        ['retention'],
        `\`retention\` evaluates to the column "${expiry}", which \`columns\` does not declare.`,
      );
    } else {
      report(
        'resource_reference',
        ['retention', 'column'],
        `\`columns\` does not declare "${expiry}".`,
      );
    }
  }
  for (const { name, fields } of names) {
    if (name !== undefined && !declared.has(name)) {
      report('resource_reference', fields, `\`columns\` does not declare "${name}".`);
    }
  }
  if (checks === null) {
    return issues;
  }
  const expressions: Array<{ sql: string | undefined; fields: Array<string | number> }> = [
    ...(table.order_by ?? []).map((sql, i) => ({ sql, fields: ['order_by', i] })),
    { sql: table.partition_by, fields: ['partition_by'] },
  ];
  for (const [name, column] of Object.entries(table.columns)) {
    expressions.push({ sql: column.default, fields: ['columns', name, 'default'] });
    const support = checks.columnType(column.type);
    if (!support.ok) {
      report(
        'resource_expression',
        ['columns', name, 'type'],
        `\`${column.type}\` does not parse as a column type: ${support.reason}.`,
      );
    }
    const codec = column.codec === undefined ? null : checks.columnCodec(column.codec);
    if (codec !== null && !codec.ok) {
      report(
        'resource_expression',
        ['columns', name, 'codec'],
        `\`${column.codec}\` does not parse as a codec list: ${codec.reason}.`,
      );
    }
  }
  for (const [name, index] of Object.entries(table.indexes ?? {})) {
    expressions.push({ sql: index.expression, fields: ['indexes', name, 'expression'] });
    const support = checks.indexType(index.type);
    if (!support.ok) {
      report(
        'resource_expression',
        ['indexes', name, 'type'],
        `\`${index.type}\` does not parse as an index type: ${support.reason}.`,
      );
    }
  }
  for (const { sql, fields } of expressions) {
    if (sql === undefined) {
      continue;
    }
    const read = columnReads(sql, build, checks);
    if ('refused' in read) {
      report(read.kind, fields, read.refused);
      continue;
    }
    for (const name of read.names) {
      if (!declared.has(name)) {
        report(
          'resource_reference',
          fields,
          `\`${sql}\` reads "${name}", which \`columns\` does not declare.`,
        );
      }
    }
  }
  return issues;
}

/**
 * Returns the column names read by `sql`, or why `sql` is not one expression
 * over unqualified column names.
 */
function columnReads(
  sql: string,
  build: QueryBuilder,
  checks: ResourceChecks,
): { names: ReadonlySet<string> } | { refused: string; kind: ResourceIssueKind } {
  const dialect = checks.dialect.query;
  let node: QueryExpressionNode;
  try {
    node = dialect.parseExpressionOrThrow(build, sql);
  } catch (error) {
    if (!QueryParseError.is(error)) {
      throw error;
    }
    return {
      kind: 'resource_expression',
      refused: `\`${sql}\` does not parse as one SQL expression: ${error.message}.`,
    };
  }
  if (NodeRead.of(node).view().is('syntax')) {
    return {
      kind: 'resource_expression',
      refused: `\`${sql}\` does not parse as one SQL expression.`,
    };
  }
  const names = freeNames(levelReferences(node.parse(dialect.context), dialect.context));
  if (names === undefined) {
    return {
      kind: 'resource_reference',
      refused: `\`${sql}\` reads a qualified name, a subquery, \`*\`, or a named window. Write an expression over the names in \`columns\`.`,
    };
  }
  return { names };
}

/** The pointer to `fields` under the `table` object of `declaration`. */
function fieldPointer(
  declaration: ResolvedTableDeclaration,
  ...fields: ReadonlyArray<string | number>
): string {
  return [declaration.pointer, ...fields.map((field) => escapePointerSegment(String(field)))].join(
    '/',
  );
}

/** An enabled declaration with the file and frame that hold it. */
interface Located {
  path: string;
  frame: string;
  /** `<path>#<key>`. */
  ref: string;
  declaration: ResolvedTableDeclaration;
}

/**
 * Compares enabled `table` entries across every resources file in `files` and
 * returns issues by file path:
 *
 * - two entries hosted on one frame that declare the same table name;
 * - an entry with the name of an enabled inline view hosted on the same frame;
 * - two `managed: true` entries that declare one physical table;
 * - a `managed: false` entry with a column that the managed entry of the same
 *   physical table lacks or declares with another type. Types are compared as
 *   written.
 *
 * A physical table is a database and a name. Validation does not know the
 * default database name, so it treats an entry without `database` as a
 * different table from an entry that names a database, even when that
 * database is the default.
 */
export function declaredTableConflicts(
  files: readonly HostedTableDeclarations[],
): Map<string, DocumentIssue[]> {
  const issues = new Map<string, DocumentIssue[]>();
  const report = (
    { path, declaration }: Located,
    kind: ResourceIssueKind,
    fields: readonly string[],
    reason: string,
  ): void => {
    const issue = resourceIssue(
      kind,
      declaration.key,
      fieldPointer(declaration, ...fields),
      reason,
    );
    const list = issues.get(path);
    if (list === undefined) {
      issues.set(path, [issue]);
    } else {
      list.push(issue);
    }
  };
  const located: Located[] = files.flatMap(({ path, frame, tableDeclarations }) =>
    tableDeclarations
      .filter((declaration) => declaration.enabled)
      .map((declaration) => ({
        path,
        frame,
        ref: qualifiedResourceName(path, declaration.key),
        declaration,
      })),
  );
  const otherRefs = (group: readonly Located[], self: Located): string =>
    group
      .filter((other) => other !== self)
      .map((other) => other.ref)
      .join(', ');
  const nameFields = (entry: Located): string[] =>
    entry.declaration.table.name === undefined ? [] : ['name'];

  const byFrameAndName = Map.groupBy(located, ({ frame, declaration }) =>
    JSON.stringify([frame, declaration.name]),
  );
  for (const group of byFrameAndName.values()) {
    if (group.length < 2) {
      continue;
    }
    for (const entry of group) {
      report(
        entry,
        'resource_duplicate',
        nameFields(entry),
        `${otherRefs(group, entry)} also declares a table named "${entry.declaration.name}" on frame "${entry.frame}".`,
      );
    }
  }

  const inlineViews = new Map<string, string>();
  for (const { path, frame, inlineViews: views } of files) {
    for (const view of views) {
      if (view.enabled) {
        inlineViews.set(JSON.stringify([frame, view.name]), qualifiedResourceName(path, view.key));
      }
    }
  }
  for (const entry of located) {
    const { name } = entry.declaration;
    const view = inlineViews.get(JSON.stringify([entry.frame, name]));
    if (view !== undefined) {
      report(
        entry,
        'resource_duplicate',
        nameFields(entry),
        `the inline view ${view} on frame "${entry.frame}" is also named "${name}". Rename the inline view, or disable one of the entries.`,
      );
    }
  }

  const byPhysicalTable = Map.groupBy(located, ({ declaration }) =>
    JSON.stringify([declaration.table.database ?? null, declaration.name]),
  );
  for (const group of byPhysicalTable.values()) {
    const managed = group.filter(({ declaration }) => declaration.table.managed);
    if (managed.length > 1) {
      for (const entry of managed) {
        report(
          entry,
          'resource_duplicate',
          ['managed'],
          `${otherRefs(managed, entry)} also manages ${declaredTableName(entry.declaration)}. Set \`managed: false\` on every declaration of the table but one.`,
        );
      }
    }
    // With several managed declarations, the duplicate is the error to fix first.
    const [owner] = managed;
    if (managed.length !== 1 || owner === undefined) {
      continue;
    }
    const owned = new Map(Object.entries(owner.declaration.table.columns));
    const label = declaredTableName(owner.declaration);
    for (const entry of group) {
      if (entry === owner) {
        continue;
      }
      for (const [name, column] of Object.entries(entry.declaration.table.columns)) {
        const ownerColumn = owned.get(name);
        if (ownerColumn === undefined) {
          report(
            entry,
            'resource_declaration',
            ['columns', name],
            `${owner.ref}, which manages ${label}, declares no column "${name}".`,
          );
        } else if (ownerColumn.type !== column.type) {
          report(
            entry,
            'resource_declaration',
            ['columns', name, 'type'],
            `column "${name}" has the type \`${column.type}\`, and ${owner.ref}, which manages ${label}, declares \`${ownerColumn.type}\`.`,
          );
        }
      }
    }
  }
  return issues;
}
