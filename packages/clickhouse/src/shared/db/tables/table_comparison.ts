import { T } from '@noemata/clickhouse-sql/artifacts/tokens.ts';
import { isSignificant, tokenize } from '@noemata/clickhouse-sql/lexer.ts';
import type { TableDeclaration } from '@noemata/db/resources/table_declaration.ts';
import type { ResourceStatement } from '../resources/resource_steps.ts';
import {
  defaultExpressionReads,
  defaultReadCycle,
  describeDefaultReadCycle,
  orderedByDefaultReads,
  type ColumnDefaultReads,
} from './column_default_reads.ts';
import type { CatalogColumn, CatalogTable } from './table_catalog.ts';
import type { DeclaredColumnForm, DeclaredTableForms } from './declared_table_forms.ts';
import { parseEngineFull } from './engine_full.ts';
import {
  ownTableStatement,
  addColumnStatement,
  addIndexStatement,
  columnCommentStatement,
  columnDefaultStatement,
  createTableStatement,
  declaredEngine,
  retentionStatement,
} from './table_ddl.ts';
import { tableOwner } from './table_owner.ts';
import {
  catalogRetentionRules,
  renderRetention,
  retentionRules,
  sameRetention,
} from './table_retention.ts';

/** Why publication refuses a declared table. */
export interface TableRefusal {
  reason: string;
  /**
   * For a managed declaration of a table that another deployment owns: that
   * deployment. `null` for every other refusal.
   */
  ownership: { owner: string } | null;
}

/** The result of comparing one declaration with the catalog. */
export interface TableComparison {
  refusals: readonly TableRefusal[];
  /** Differences that publication reports and does not act on. */
  notices: readonly string[];
  /** The statements that bring the table to a managed declaration, in the order they run. */
  statements: readonly ResourceStatement[];
  /** Whether the statements create the table. */
  creates: boolean;
  /**
   * For an existing table without an owner comment whose managed declaration,
   * compared as the table's owner, is not refused: the comment that the owner
   * comment replaces, `null` for an empty comment. The statements then start
   * by writing the owner comment. `null` for every other comparison.
   */
  adoption: { replacedComment: string | null } | null;
}

export interface TableComparisonInput {
  /** The table as `<database>.<name>`. */
  table: string;
  declaration: TableDeclaration;
  forms: DeclaredTableForms;
  /** The table as the catalog reports it, or `null` for a table that does not exist. */
  catalog: CatalogTable | null;
  /** The deployment that compares. */
  deployment: string;
  /** Whether the table's database has the `Replicated` engine. */
  replicated: boolean;
  /**
   * For a `managed: false` declaration: the type of each column the table
   * has after the steps of the managed declaration of the same table, by
   * column name, when those steps create the table or add a column to it.
   * Empty otherwise. A declared column that the catalog table lacks is
   * compared with the column of its name among them.
   */
  pendingColumns: ReadonlyMap<string, string>;
  /**
   * Columns declared by other enabled entries of the same table. A catalog
   * column in this set is not reported as undeclared. Multiple
   * `managed: false` entries can list the columns their frames read.
   */
  siblingColumns: ReadonlySet<string>;
}

/** The default kinds of a column that a writer cannot insert a value into, or that stores none. */
const DERIVED_KINDS: ReadonlySet<string> = new Set(['MATERIALIZED', 'ALIAS', 'EPHEMERAL']);

const NO_CHANGE = 'Publication does not change it.';

/**
 * Compares `input.declaration` with `input.catalog`.
 *
 * A field that the declaration omits is not compared, whatever `managed`
 * is: an undeclared default, column comment, retention, partition key,
 * engine, sort key, codec, index, or setting stays as the catalog has it.
 *
 * A `managed: false` declaration produces no statements. A missing declared
 * column or a column of another type is refused. Each other difference
 * between a declared field and the catalog is a notice. For a table that
 * does not exist and that `input.pendingColumns` describes, the declared
 * columns are compared with the pending columns, and no other field is
 * compared.
 *
 * A `managed: true` declaration creates a missing table. It is refused for a
 * table that another deployment owns or for a column of another type. A table
 * without an owner comment is compared as owned by the deployment, and the
 * comparison reports an `adoption` whose first statement writes the owner
 * comment. For a table the deployment owns or
 * adopts, the statements add missing columns and indexes and set a declared
 * default, column comment, or retention that differs. A column is added after the added
 * columns that its default reads, and in declaration order otherwise. A
 * default is set after the defaults of the columns that it reads, directly
 * or through the defaults the table keeps, so the defaults form no cycle
 * between two statements. A declaration whose defaults form a cycle with the
 * defaults the table keeps is refused. No statement removes a default, a
 * comment, or a `TTL` clause. A different engine, sort key, partition key,
 * codec, index definition, or setting is a notice. A setting is compared
 * with the text that `engine_full` reports, which lists the settings a table
 * was created or altered with.
 *
 * Reports catalog columns absent from the declaration and
 * `input.siblingColumns` in one notice. The notice omits `MATERIALIZED`,
 * `ALIAS`, and `EPHEMERAL` columns, which `column` entries declare.
 */
export function compareDeclaredTable(input: TableComparisonInput): TableComparison {
  const { table, declaration, forms, catalog } = input;
  const { managed } = declaration;
  const refusals: TableRefusal[] = [];
  const notices: string[] = [];
  const refuse = (reason: string) => refusals.push({ reason, ownership: null });
  // The layout a managed declaration creates its table with; `null` for a `managed: false` declaration.
  const creation =
    managed && declaration.engine !== undefined && forms.sortingKey !== null
      ? { engine: declaration.engine, sortingKey: forms.sortingKey }
      : null;
  if (managed && creation === null) {
    refuse('a managed table requires `engine` and `order_by`.');
    return { refusals, notices, statements: [], creates: false, adoption: null };
  }
  if (catalog === null) {
    if (creation === null) {
      if (input.pendingColumns.size === 0) {
        return {
          refusals,
          notices: [
            'the table does not exist, or the account holds no grant on it. Queries that read it fail until it exists.',
          ],
          statements: [],
          creates: false,
          adoption: null,
        };
      }
      // The managed declaration of the table creates it with the pending columns.
      for (const column of forms.columns) {
        const reason = columnRefusal(column, input.pendingColumns.get(column.name));
        if (reason !== null) {
          refuse(reason);
        }
      }
      return { refusals, notices, statements: [], creates: false, adoption: null };
    }
    return {
      refusals,
      notices,
      statements: [
        createTableStatement({
          table,
          declaration,
          engine: creation.engine,
          forms,
          sortingKey: creation.sortingKey,
          deployment: input.deployment,
          replicated: input.replicated,
        }),
      ],
      creates: true,
      adoption: null,
    };
  }
  const owner = tableOwner(catalog.comment);
  if (managed && owner !== null && owner !== input.deployment) {
    refusals.push({
      reason: `the deployment "${owner}" owns the table. Set \`managed\` to \`false\` to read the table without changing it. The deployment "${input.deployment}" can adopt the table after "${owner}" releases it.`,
      ownership: { owner },
    });
    return { refusals, notices, statements: [], creates: false, adoption: null };
  }

  const added: DeclaredColumnForm[] = [];
  // The statement that sets the default of each column whose declared default differs, by column name.
  const defaults = new Map<string, ResourceStatement>();
  const comments: ResourceStatement[] = [];
  const catalogColumns = new Map(catalog.columns.map((column) => [column.name, column]));
  for (const column of forms.columns) {
    const existing = catalogColumns.get(column.name);
    if (existing === undefined && managed) {
      added.push(column);
      continue;
    }
    const reason = columnRefusal(column, existing?.type ?? input.pendingColumns.get(column.name));
    if (reason !== null) {
      refuse(reason);
    } else if (existing !== undefined) {
      compareColumn(table, column, existing, managed, { notices, defaults, comments });
    }
  }
  const declared = new Set(forms.columns.map(({ name }) => name));
  const undeclared = catalog.columns.filter(
    ({ name, defaultKind }) =>
      !declared.has(name) && !input.siblingColumns.has(name) && !DERIVED_KINDS.has(defaultKind),
  );
  if (undeclared.length > 0) {
    notices.push(
      `the table has ${undeclared.length === 1 ? 'a column' : `${undeclared.length} columns`} that no entry declares: ${undeclared.map(({ name }) => `"${name}"`).join(', ')}.`,
    );
  }

  const engineFull = parseEngineFull(catalog.engineFull);
  if (declaration.engine !== undefined) {
    const engine = declaredEngine(declaration.engine);
    const base = catalog.engine.replace(/^(Replicated|Shared)/, '');
    if (
      base !== engine.name ||
      engine.arguments.length !== engineFull.arguments.length ||
      engine.arguments.some((argument, i) => argument !== engineFull.arguments[i])
    ) {
      notices.push(
        `the table's engine is \`${engineText(catalog.engine, engineFull.arguments)}\`, and the entry declares \`${engineText(engine.name, engine.arguments)}\`. ${NO_CHANGE}`,
      );
    }
  }
  if (forms.sortingKey !== null) {
    const sortingKey = forms.sortingKey.join(', ');
    if (unwrapped(catalog.sortingKey) !== sortingKey) {
      notices.push(
        `the table's sort key is \`${catalog.sortingKey}\`, and the entry declares \`${sortingKey}\`. ${NO_CHANGE}`,
      );
    }
  }
  if (
    forms.partitionKey !== null &&
    unwrapped(catalog.partitionKey) !== unwrapped(forms.partitionKey)
  ) {
    notices.push(
      `the table's partition key is ${catalog.partitionKey === '' ? 'not set' : `\`${catalog.partitionKey}\``}, and the entry declares \`${forms.partitionKey}\`. ${NO_CHANGE}`,
    );
  }

  const retention: ResourceStatement[] = [];
  if (declaration.retention !== undefined) {
    const rules = retentionRules(declaration.retention);
    const catalogRules = engineFull.ttl === null ? null : catalogRetentionRules(engineFull.ttl);
    if (catalogRules === null || !sameRetention(rules, catalogRules)) {
      const ttl = renderRetention(rules);
      if (managed) {
        retention.push(retentionStatement(table, ttl, engineFull.ttl));
      } else {
        notices.push(
          `the table's retention is ${engineFull.ttl === null ? 'not set' : `\`${engineFull.ttl}\``}, and the entry declares \`${ttl}\`.`,
        );
      }
    }
  }

  const indexes: ResourceStatement[] = [];
  const catalogIndexes = new Map(catalog.indexes.map((index) => [index.name, index]));
  for (const index of forms.indexes) {
    const existing = catalogIndexes.get(index.name);
    if (existing === undefined) {
      if (managed) {
        indexes.push(addIndexStatement(table, index));
      } else {
        notices.push(`the table has no index "${index.name}".`);
      }
      continue;
    }
    if (
      existing.expression !== index.expression ||
      existing.type !== index.type ||
      (index.granularity !== null && existing.granularity !== index.granularity)
    ) {
      const granularity = index.granularity === null ? '' : ` GRANULARITY ${index.granularity}`;
      notices.push(
        `the table's index "${index.name}" is \`${existing.expression} TYPE ${existing.type} GRANULARITY ${existing.granularity}\`, and the entry declares \`${index.expression} TYPE ${index.type}${granularity}\`. ${NO_CHANGE}`,
      );
    }
  }

  for (const [name, value] of Object.entries(declaration.settings ?? {})) {
    // The catalog reports the settings a table was created or altered with, as they were written.
    const existing = engineFull.settings.get(name);
    if (existing !== String(value)) {
      notices.push(
        `the table ${existing === undefined ? `does not set \`${name}\`` : `sets \`${name}\` to \`${existing}\``}, and the entry declares \`${value}\`. Publication applies settings when it creates a table.`,
      );
    }
  }

  // ClickHouse refuses to add a column whose default reads a column the table does not have yet.
  const additions = orderedByDefaultReads(added).map((column) => addColumnStatement(table, column));
  const planned = defaults.size === 0 ? [] : plannedDefaults(catalog, forms, added, defaults);
  const cycle = defaultReadCycle(planned);
  if (cycle !== null) {
    refuse(
      `the declared defaults form a cycle with the defaults the table has: ${describeDefaultReadCycle(cycle)}. ClickHouse does not set such a default.`,
    );
  }
  // ClickHouse refuses a default that forms a cycle with the defaults the table has at that statement.
  const defaultChanges = orderedByDefaultReads(planned).flatMap(
    ({ name }) => defaults.get(name) ?? [],
  );
  // A refusal stops publication, so a refused declaration plans no statements.
  if (refusals.length > 0) {
    return { refusals, notices, statements: [], creates: false, adoption: null };
  }
  const statements = [...additions, ...defaultChanges, ...comments, ...indexes, ...retention];
  if (!managed || owner !== null) {
    return { refusals, notices, statements, creates: false, adoption: null };
  }
  return {
    refusals,
    notices,
    statements: [ownTableStatement(table, input.deployment), ...statements],
    creates: false,
    adoption: { replacedComment: catalog.comment === '' ? null : catalog.comment },
  };
}

/**
 * Returns each column the table has after the statements of a managed
 * declaration, with the columns its default reads then. An added column and
 * a column in `defaults` have their declared default. Every other column
 * keeps what `catalog` reports ({@link keptDefaultReads}). The declared
 * columns come first, in declaration order.
 */
function plannedDefaults(
  catalog: CatalogTable,
  forms: DeclaredTableForms,
  added: readonly DeclaredColumnForm[],
  defaults: ReadonlyMap<string, ResourceStatement>,
): ColumnDefaultReads[] {
  const declared = new Set(forms.columns.map(({ name }) => name));
  const set = new Set([...added.map(({ name }) => name), ...defaults.keys()]);
  const catalogColumns = new Map(catalog.columns.map((column) => [column.name, column]));
  return [
    ...forms.columns.map((column) => {
      const kept = set.has(column.name) ? undefined : catalogColumns.get(column.name);
      return kept === undefined ? column : keptDefaultReads(kept);
    }),
    ...catalog.columns.filter(({ name }) => !declared.has(name)).map(keptDefaultReads),
  ];
}

/**
 * Returns the names that the `DEFAULT`, `MATERIALIZED`, `ALIAS`, or
 * `EPHEMERAL` expression of the catalog column `column` reads. An expression
 * whose names cannot be listed (`DefaultExpressionReads`) counts as reading
 * no column.
 */
function keptDefaultReads({
  name,
  defaultKind,
  defaultExpression,
}: CatalogColumn): ColumnDefaultReads {
  const reads = defaultKind === '' ? null : defaultExpressionReads(defaultExpression);
  return { name, defaultReads: reads === null || 'unread' in reads ? [] : [...reads.names] };
}

/**
 * Returns why `column` is refused for a table whose column of the same name
 * has the type `type`, or has no such column when `type` is `undefined`.
 * Returns `null` when the types are equal.
 */
function columnRefusal(column: DeclaredColumnForm, type: string | undefined): string | null {
  if (type === undefined) {
    return `the table has no column "${column.name}".`;
  }
  return type === column.type
    ? null
    : `column "${column.name}" has the type \`${type}\`, and the entry declares \`${column.type}\`. Publication does not change a column type.`;
}

/**
 * Compares the declared default, comment, and codec of a column with the
 * catalog column of its name and type. A field the column omits is not
 * compared.
 */
function compareColumn(
  table: string,
  column: DeclaredColumnForm,
  existing: CatalogColumn,
  managed: boolean,
  out: {
    notices: string[];
    defaults: Map<string, ResourceStatement>;
    comments: ResourceStatement[];
  },
): void {
  const { name } = column;
  const existingDefault = existing.defaultKind === 'DEFAULT' ? existing.defaultExpression : null;
  if (DERIVED_KINDS.has(existing.defaultKind)) {
    out.notices.push(
      `column "${name}" is \`${existing.defaultKind} ${existing.defaultExpression}\` in the table, and the entry declares a column that a writer inserts. ${NO_CHANGE}`,
    );
  } else if (column.default !== null && column.default !== existingDefault) {
    if (managed) {
      out.defaults.set(name, columnDefaultStatement(table, name, column.default, existingDefault));
    } else {
      out.notices.push(
        `column "${name}" has ${existingDefault === null ? 'no default' : `the default \`${existingDefault}\``}, and the entry declares \`${column.default}\`.`,
      );
    }
  }
  if (column.comment !== null && column.comment !== existing.comment) {
    if (managed) {
      out.comments.push(columnCommentStatement(table, name, column.comment));
    } else {
      out.notices.push(
        `column "${name}" has ${existing.comment === '' ? 'no comment' : `the comment "${existing.comment}"`}, and the entry declares "${column.comment}".`,
      );
    }
  }
  if (column.codec !== null && column.codec !== existing.codec) {
    out.notices.push(
      `column "${name}" has ${existing.codec === '' ? 'no codec' : `the codec \`${existing.codec}\``}, and the entry declares \`${column.codec}\`. ${NO_CHANGE}`,
    );
  }
}

/** An engine with its column arguments, as a notice shows it. */
function engineText(name: string, args: readonly string[]): string {
  return args.length === 0 ? name : `${name}(${args.join(', ')})`;
}

/**
 * Returns `expression` without a pair of parentheses that encloses all of
 * it. The catalog reports the sort key `ORDER BY (t)` as `(t)` and the sort
 * key `ORDER BY t` as `t`.
 */
function unwrapped(expression: string): string {
  const stream = tokenize(expression);
  const significant: number[] = [];
  for (let i = 0; i < stream.count; i++) {
    if (stream.kinds[i] !== T.EndOfStream && isSignificant(stream.kinds[i]!)) {
      significant.push(i);
    }
  }
  if (significant.length < 2 || stream.kinds[significant[0]!] !== T.OpeningRoundBracket) {
    return expression;
  }
  let depth = 0;
  for (const [position, i] of significant.entries()) {
    const kind = stream.kinds[i];
    if (kind === T.OpeningRoundBracket) {
      depth++;
    } else if (kind === T.ClosingRoundBracket) {
      depth--;
      if (depth === 0 && position < significant.length - 1) {
        return expression;
      }
    }
  }
  const first = significant[0]!;
  const last = significant.at(-1)!;
  return expression.slice(stream.ends[first]!, stream.starts[last]!).trim();
}
