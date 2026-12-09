import type { PublishedTable } from '@noemata/frames/shared/db/resources/table_declaration.ts';
import type {
  PendingColumn,
  PendingTable,
} from '@noemata/frames/shared/view/model/pending_table.ts';
import type { ResourceSQL } from '../resources/resource_sql.ts';
import type {
  ResourceChange,
  ResourceStatement,
  ResourceStep,
} from '../resources/resource_steps.ts';
import { transitiveDefaultReads, type ColumnDefaultReads } from './column_default_reads.ts';
import { readDeclaredTableForms } from './declared_table_forms.ts';
import { readTableCatalog } from './table_catalog.ts';
import { compareDeclaredTable, type TableRefusal } from './table_comparison.ts';
import { releaseTableStatement } from './table_ddl.ts';
import { tableOwnerComment } from './table_owner.ts';

/** A refused `table` entry. */
export interface DeclaredTableRefusal extends TableRefusal {
  /** The entry as `<path>#<key>`. */
  resource: string;
  /** The table as `<database>.<name>`. */
  table: string;
}

/** A difference between a `table` entry and the catalog that publication reports and does not act on. */
export interface ResourceNotice {
  /** The entry as `<path>#<key>`. */
  resource: string;
  /** The table as `<database>.<name>`. */
  table: string;
  message: string;
}

/**
 * A table that the deployment owns and that no enabled `managed: true` entry
 * declares. Publication clears its owner comment after the revision is
 * served and changes nothing else.
 */
export interface TableRelease {
  /** The table as `<database>.<name>`. */
  table: string;
  statement: ResourceStatement;
}

/**
 * A table that exists without an owner comment and that an enabled
 * `managed: true` entry declares. Publication records the deployment as its
 * owner, as the first step of the table, when the user approves the
 * adoption.
 */
export interface TableAdoption {
  /** The table as `<database>.<name>`. */
  table: string;
  /** The entry that manages the table, as `<path>#<key>`. */
  resource: string;
  /** The comment that the owner comment replaces, or `null` for a table without a comment. */
  replacedComment: string | null;
}

/** The steps of one declared table and the objects they change. */
export interface DeclaredTableSteps {
  /** The table as `<database>.<name>`. */
  table: string;
  steps: readonly ResourceStep[];
  changes: readonly ResourceChange[];
  /**
   * The columns the table has once the steps ran, when the steps create the
   * table or add a column to it. `null` when the catalog reports every
   * column the table has after the steps.
   */
  columns: readonly { name: string; type: string }[] | null;
  /** Whether the steps create the table. */
  creates: boolean;
  /**
   * What the steps add to the catalog that a read of the table depends on:
   * the table, or the declared columns it lacks. `null` when the steps
   * change only defaults, comments, indexes, or retention.
   */
  adds: PendingTable | null;
}

/** The pending state of one physical table, for a report. */
export interface PendingDeclaredTable {
  /** The table as `<database>.<name>`. */
  table: string;
  pending: PendingTable;
}

/**
 * The tables and columns that the statements of a plan add, which reads
 * compiled from the planned revision depend on before the plan runs.
 */
export interface PendingDeclaredTables {
  /**
   * By the `<path>#<key>` of each enabled entry: what the plan adds to the
   * entry's table. An entry that is not managed is listed with the columns
   * it declares among those the managed entry of its table adds, each with
   * the type and default of the managed entry. An entry whose table and
   * declared columns exist is not listed.
   */
  entries: ReadonlyMap<string, PendingTable>;
  /** What the plan adds to each physical table, in plan order. */
  tables: readonly PendingDeclaredTable[];
}

/** The comparison of a deployment's enabled `table` entries with the catalog. */
export interface DeclaredTablesPlan {
  /** The declared tables whose managed entry plans statements. */
  tables: readonly DeclaredTableSteps[];
  /** The tables and columns that the statements of {@link tables} add. */
  pending: PendingDeclaredTables;
  refusals: readonly DeclaredTableRefusal[];
  notices: readonly ResourceNotice[];
  releases: readonly TableRelease[];
  /** The tables whose steps start by recording the deployment as their owner. */
  adoptions: readonly TableAdoption[];
}

export interface PlanDeclaredTablesOptions {
  sql: ResourceSQL;
  /** The enabled `table` entries of the revision. */
  declarations: readonly PublishedTable[];
  /** The deployment that plans, whose name the owner comment records. */
  deployment: string;
  /** The default database, which qualifies a table declared without `database`. */
  database: string;
  signal: AbortSignal;
}

/**
 * Compares each of `options.declarations` with the catalog and returns the
 * statements of the managed entries as steps, the refusals, the notices,
 * the tables to adopt, and the tables to release. Sends no statement that
 * changes a table. The steps of an adopted table start with the statement
 * that records the deployment as its owner.
 *
 * Several entries can declare one physical table. Two managed entries of a
 * table are both refused. A `managed: false` entry is compared with the
 * columns the table has after the steps of the managed entry of the same
 * table: the catalog columns and the columns the steps add, or the managed
 * entry's columns when the steps create the table. An entry reports a
 * catalog column as undeclared only when no entry of the table declares the
 * column. `options.database` qualifies each entry, so an entry without
 * `database` and an entry that names the default database declare one table.
 */
export async function planDeclaredTables(
  options: PlanDeclaredTablesOptions,
): Promise<DeclaredTablesPlan> {
  const { sql, deployment, signal } = options;
  const declarations = options.declarations.map((declared) => ({
    declared,
    table: qualifiedDeclaredTable(declared, options.database),
  }));
  const tables = [...new Set(declarations.map(({ table }) => table))];
  const indexed = [
    ...new Set(
      declarations
        .filter(({ declared }) => Object.keys(declared.table.indexes ?? {}).length > 0)
        .map(({ table }) => table),
    ),
  ];
  const [catalog, forms] = await Promise.all([
    readTableCatalog(sql, { tables, indexed, ownerComment: tableOwnerComment(deployment) }, signal),
    readDeclaredTableForms(
      sql,
      declarations.map(({ declared }) => declared.table),
      signal,
    ),
  ]);
  const formsOf = new Map(declarations.map(({ declared }, i) => [declared, forms[i]!]));

  const refusals: DeclaredTableRefusal[] = [];
  const notices: ResourceNotice[] = [];
  const planned: DeclaredTableSteps[] = [];
  const adoptions: TableAdoption[] = [];
  const pendingEntries = new Map<string, PendingTable>();
  const managedTables = new Set<string>();
  for (const [table, group] of Map.groupBy(declarations, ({ table }) => table)) {
    const database = table.slice(0, table.indexOf('.'));
    const refuse = (resource: string, refusal: TableRefusal) =>
      refusals.push({ resource, table, ...refusal });
    const columnsOf = (declared: PublishedTable): string[] => {
      const result = formsOf.get(declared)!;
      return 'refused' in result ? [] : result.forms.columns.map(({ name }) => name);
    };
    const compare = (declared: PublishedTable, pendingColumns: ReadonlyMap<string, string>) => {
      const result = formsOf.get(declared)!;
      if ('refused' in result) {
        refuse(declared.resource, { reason: result.refused, ownership: null });
        return null;
      }
      const comparison = compareDeclaredTable({
        table,
        declaration: declared.table,
        forms: result.forms,
        catalog: catalog.tables.get(table) ?? null,
        deployment,
        replicated: catalog.databases.get(database) === 'Replicated',
        pendingColumns,
        siblingColumns: new Set(
          group.flatMap((other) => (other.declared === declared ? [] : columnsOf(other.declared))),
        ),
      });
      for (const refusal of comparison.refusals) {
        refuse(declared.resource, refusal);
      }
      for (const message of comparison.notices) {
        notices.push({ resource: declared.resource, table, message });
      }
      return { comparison, forms: result.forms };
    };

    const managed = group.filter(({ declared }) => declared.table.managed);
    if (managed.length > 0) {
      managedTables.add(table);
    }
    let pending: DeclaredTableSteps | null = null;
    let addedReads: readonly ColumnDefaultReads[] = [];
    if (managed.length > 1) {
      for (const { declared } of managed) {
        const others = managed
          .filter((other) => other.declared !== declared)
          .map((other) => other.declared.resource);
        refuse(declared.resource, {
          reason: `${others.join(', ')} also manages the table. Set \`managed: false\` on every declaration of the table but one.`,
          ownership: null,
        });
      }
    } else if (managed.length === 1) {
      const { declared } = managed[0]!;
      // Installation creates the deployment's own database before its steps run.
      if (!catalog.databases.has(database) && database !== deployment) {
        refuse(declared.resource, {
          reason: `the database "${database}" does not exist. Create it, or declare the table in another database.`,
          ownership: null,
        });
      } else {
        const compared = compare(declared, new Map());
        const adoption = compared?.comparison.adoption ?? null;
        if (adoption !== null) {
          adoptions.push({ table, resource: declared.resource, ...adoption });
        }
        const statements = compared?.comparison.statements ?? [];
        if (compared !== null && statements.length > 0) {
          const { comparison } = compared;
          const existing = catalog.tables.get(table)?.columns ?? [];
          const names = new Set(existing.map(({ name }) => name));
          const added = compared.forms.columns.filter(({ name }) => !names.has(name));
          addedReads = added;
          const addedColumns = new Map<string, PendingColumn>(
            added.map((column) => [column.name, { type: column.type, default: column.default }]),
          );
          pending = {
            table,
            steps: statements.map((statement) => ({
              resource: declared.resource,
              metadata: statement,
            })),
            changes: [
              {
                resource: declared.resource,
                kind: 'table',
                name: table,
                change: comparison.creates ? 'create' : 'update',
              },
            ],
            columns:
              added.length === 0
                ? null
                : [...existing, ...added].map(({ name, type }) => ({ name, type })),
            creates: comparison.creates,
            adds: comparison.creates
              ? { created: {} }
              : addedColumns.size > 0
                ? { added: { columns: addedColumns } }
                : null,
          };
          planned.push(pending);
        }
      }
    }
    for (const { declared } of group) {
      const read = pendingRead(declared, pending?.adds ?? null, addedReads);
      if (read !== null) {
        pendingEntries.set(declared.resource, read);
      }
    }
    const pendingColumns = new Map(pending?.columns?.map(({ name, type }) => [name, type]));
    for (const { declared } of group) {
      if (!declared.table.managed) {
        compare(declared, pendingColumns);
      }
    }
  }
  return {
    tables: planned,
    pending: {
      entries: pendingEntries,
      tables: planned.flatMap(({ table, adds }) =>
        adds === null ? [] : [{ table, pending: adds }],
      ),
    },
    refusals,
    notices,
    releases: catalog.owned
      .filter((table) => !managedTables.has(table))
      .map((table) => ({ table, statement: releaseTableStatement(table) })),
    adoptions,
  };
}

/**
 * What `adds`, the additions that the managed entry of a table plans,
 * changes about the reads of `declared`, an entry of the same table: the
 * table itself, or the added columns that `declared` declares together with
 * the added columns their defaults read, directly or through other
 * defaults. `addedReads` lists the added columns with the columns their
 * defaults read. `null` when the reads of `declared` depend on no addition.
 */
function pendingRead(
  declared: PublishedTable,
  adds: PendingTable | null,
  addedReads: readonly ColumnDefaultReads[],
): PendingTable | null {
  if (adds === null || 'created' in adds) {
    return adds;
  }
  const kept = new Set<string>();
  for (const name of adds.added.columns.keys()) {
    if (Object.hasOwn(declared.table.columns, name)) {
      kept.add(name);
      for (const read of transitiveDefaultReads(addedReads, name)) {
        kept.add(read);
      }
    }
  }
  const columns = new Map([...adds.added.columns].filter(([name]) => kept.has(name)));
  return columns.size === 0 ? null : { added: { columns } };
}

/** The table that `declared` declares, as `<database>.<name>`. */
function qualifiedDeclaredTable(declared: PublishedTable, database: string): string {
  return `${declared.table.database ?? database}.${declared.name}`;
}
