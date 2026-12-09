import { bindExternalColumns } from './bind_in_memory_plan.ts';
import { InMemoryTableColumns } from './in_memory_table_columns.ts';
import { sameValueType, type InMemoryValueType } from './in_memory_type.ts';
import type { InMemoryExternalColumns, InMemorySchema } from './query_plan.ts';

/**
 * The columns of an input table of a statement plan. It records what the
 * typing and the pruning of the plan read of the input's schema
 * ({@link reads}).
 */
export class InMemoryInputColumns extends InMemoryTableColumns {
  /** The name of each column that a read named. */
  readonly #named = new Set<string>();
  /** Whether a read listed the names of every column. */
  #listed = false;
  /** The sources of the bound plan that read the input. */
  readonly #sources: InMemoryExternalColumns<number>[] = [];
  /**
   * The column names that the statement can read of the input, or `null`
   * when a `*` of the statement reads every column
   * (`statementInputColumns`).
   */
  readonly #readable: ReadonlySet<string> | null;
  /** The input's columns that the statement can read, in table order; `null` until {@link names} lists them. */
  #readableColumns: ReadonlySet<string> | null = null;

  constructor(schema: InMemorySchema, readable: ReadonlySet<string> | null) {
    super(schema);
    this.#readable = readable;
  }

  override has(name: string): boolean {
    this.#named.add(name);
    return super.has(name);
  }

  override type(name: string): InMemoryValueType | undefined {
    this.#named.add(name);
    return super.type(name);
  }

  override unorderable(name: string): boolean {
    this.#named.add(name);
    return super.unorderable(name);
  }

  override opaqueTypeId(name: string): number | undefined {
    this.#named.add(name);
    return super.opaqueTypeId(name);
  }

  /**
   * The columns that the statement can read, in table order: every column
   * for an input that a `*` reads, and otherwise the columns that an
   * expression of the statement names, or the first column when the
   * statement names none. A join lists the columns of its sides, so it
   * carries no other column that the statement cannot read.
   */
  override names(): ReadonlySet<string> {
    const readable = this.#readable;
    if (readable === null) {
      this.#listed = true;
      return super.names();
    }
    let columns = this.#readableColumns;
    if (columns === null) {
      const listed = new Set<string>();
      for (const name of super.names()) {
        if (readable.has(name)) {
          listed.add(name);
        }
      }
      // The list reads whether the input has each name that the statement names.
      for (const name of readable) {
        this.#named.add(name);
      }
      if (listed.size === 0) {
        // A table without columns has no rows, so the list keeps one column for the row count.
        // `anyColumn` records the read: the column it returns, or that the input has no column.
        const first = this.anyColumn();
        if (first !== undefined) {
          listed.add(first);
        }
      }
      columns = this.#readableColumns = listed;
    }
    return columns;
  }

  override anyColumn(): string | undefined {
    const name = super.anyColumn();
    if (name === undefined) {
      this.#listed = true;
    } else {
      this.#named.add(name);
    }
    return name;
  }

  override bind(external: InMemoryExternalColumns<number>): void {
    for (const { source } of external.columns) {
      this.#named.add(source);
    }
    this.#sources.push(external);
    super.bind(external);
  }

  /** What the typing and the pruning read of the input's schema. */
  reads(): InMemorySchemaReads {
    const { schema } = this;
    return this.#listed
      ? new InMemorySchemaReads(schema, [], this.#sources)
      : new InMemorySchemaReads(
          null,
          [...this.#named].map((name) => columnRead(schema, name)),
          this.#sources,
        );
  }
}

/** What a schema holds for the column `name`, as `InMemoryTableColumns` reads it. */
interface ColumnRead {
  readonly name: string;
  readonly present: boolean;
  readonly type: InMemoryValueType | undefined;
  readonly unorderable: boolean;
  readonly opaqueTypeId: number | undefined;
}

function columnRead(schema: InMemorySchema, name: string): ColumnRead {
  return {
    name,
    present: schema.columns.has(name),
    type: schema.scalar_types.get(name),
    unorderable: schema.unorderable.has(name),
    opaqueTypeId: schema.opaque_type_ids?.get(name),
  };
}

/**
 * The schema properties that typing and pruning read from one statement
 * input. The specialized plan serves matching schemas ({@link matches})
 * after its sources are bound to the columns' positions ({@link bind}).
 */
export class InMemorySchemaReads {
  /**
   * The schema that the plan was specialized for, when a read listed the
   * names of every column, as a `*` over the input does. The plan then serves
   * only a schema with the same columns in the same order, which
   * {@link matches} does not compare. It is `null` for a plan that names
   * the columns it reads.
   */
  readonly whole: InMemorySchema | null;
  /** What the plan's schema held for each column that a read named. */
  readonly #columns: readonly ColumnRead[];
  /** The sources of the specialized plan that read the input. */
  readonly #sources: readonly InMemoryExternalColumns<number>[];

  constructor(
    whole: InMemorySchema | null,
    columns: readonly ColumnRead[],
    sources: readonly InMemoryExternalColumns<number>[],
  ) {
    this.whole = whole;
    this.#columns = columns;
    this.#sources = sources;
  }

  /**
   * Whether `schema` holds, for each column that a read named, what the
   * plan's schema held. Reads that listed every column compare the whole
   * schema instead ({@link whole}).
   */
  matches(schema: InMemorySchema): boolean {
    for (const read of this.#columns) {
      const { name } = read;
      if (schema.columns.has(name) !== read.present) {
        return false;
      }
      const type = schema.scalar_types.get(name);
      if (
        (type === undefined || read.type === undefined
          ? type !== read.type
          : !sameValueType(type, read.type)) ||
        schema.unorderable.has(name) !== read.unorderable ||
        schema.opaque_type_ids?.get(name) !== read.opaqueTypeId
      ) {
        return false;
      }
    }
    return true;
  }

  /** Binds the plan's input sources to column positions in `schema`. */
  bind(schema: InMemorySchema): void {
    for (const source of this.#sources) {
      bindExternalColumns(source, schema.columns);
    }
  }
}
