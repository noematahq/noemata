import type { ColumnBuilderOptions, DataType } from '@uwdata/flechette';
import { ARROW_READ_OPTIONS } from '@noemata/table/arrow_read_options.ts';
import type { ColumnMeta } from '@noemata/table/value_meta.ts';

/** Options supported when creating a {@link import('./column.ts').Column}. */
export interface ColumnCreateOptions {
  readonly maxBatchRows?: number;
}

/** Options supported by the array- and document-based {@link import('./table.ts').Table} factories. */
export interface TableCreateOptions extends ColumnCreateOptions {
  readonly types?: Readonly<Record<string, DataType>>;
  readonly columnMeta?: Readonly<Record<string, ColumnMeta>>;
}

/** Flechette builder options for a new column: {@link ARROW_READ_OPTIONS}, in batches of `maxBatchRows`. */
export function arrowColumnBuilderOptions(options: ColumnCreateOptions): ColumnBuilderOptions {
  return { ...ARROW_READ_OPTIONS, maxBatchRows: options.maxBatchRows };
}
