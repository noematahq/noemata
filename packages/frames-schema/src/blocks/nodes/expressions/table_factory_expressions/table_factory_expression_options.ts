import type { DataType } from '@uwdata/flechette';
import { ts, type Schema } from '@noemata/tinyschema';
import type { ColumnCreateOptions } from '@noemata/table/table_create_options.ts';
import type { ArrowTypeSpec } from '../../../../values/arrow_type_spec.ts';
import { toArrowDataType } from '../../../../values/arrow_type_spec.ts';

export interface TableFactoryBuildOptions {
  max_batch_rows?: number;
}

export type ArrowTypeMap = Record<string, ArrowTypeSpec>;

export const buildOptionProperties: Record<string, Schema> = {
  max_batch_rows: ts.number({ minimum: 1 }),
};

export function buildOptions(input: TableFactoryBuildOptions): ColumnCreateOptions {
  return { maxBatchRows: input.max_batch_rows };
}

export function resolveTypes(
  types: ArrowTypeMap | undefined,
): Record<string, DataType> | undefined {
  return (
    types &&
    Object.fromEntries(Object.entries(types).map(([name, type]) => [name, toArrowDataType(type)]))
  );
}
