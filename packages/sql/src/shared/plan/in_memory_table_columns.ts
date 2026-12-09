import { bindExternalColumns } from './bind_in_memory_plan.ts';
import type { InMemoryValueType } from './in_memory_type.ts';
import type { InMemoryExternalColumns, InMemorySchema } from './query_plan.ts';

/** The columns of a table or of a subquery's output, as typing and pruning read them. */
export class InMemoryTableColumns {
  protected readonly schema: InMemorySchema;

  constructor(schema: InMemorySchema) {
    this.schema = schema;
  }

  has(name: string): boolean {
    return this.schema.columns.has(name);
  }

  /** The scalar type of the column `name`, or `undefined` for an opaque or missing column. */
  type(name: string): InMemoryValueType | undefined {
    return this.schema.scalar_types.get(name);
  }

  unorderable(name: string): boolean {
    return this.schema.unorderable.has(name);
  }

  /** The Arrow type ID of the opaque column `name`, when the schema knows it. */
  opaqueTypeId(name: string): number | undefined {
    return this.schema.opaque_type_ids?.get(name);
  }

  /** Every column name, in table order. */
  names(): ReadonlySet<string> {
    return this.schema.columns;
  }

  /**
   * The name of some column of the input, which a plan that reads no column
   * reads for the row count, or `undefined` for an input without columns.
   */
  anyColumn(): string | undefined {
    for (const name of this.schema.columns) {
      return name;
    }
    return undefined;
  }

  /** Writes the position of each column that `external` reads into `external.positions`. */
  bind(external: InMemoryExternalColumns<number>): void {
    bindExternalColumns(external, this.schema.columns);
  }
}
