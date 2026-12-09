import { publishBoundInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import type { DensifyFillValue } from '@noemata/frames-schema/blocks/nodes/expressions/densify/densify_schema.ts';
import type { Table } from '@noemata/table/table.ts';
import { EMPTY_META } from '@noemata/table/value_meta.ts';
import { validateDensifyColumns } from './densify.ts';

/** Plans a densification instruction for a source table; bucket bounds travel with the table. */
export class DensifyPlan {
  readonly #along: string;
  readonly #by: readonly string[];
  readonly #fill: DensifyFillValue;

  constructor(along: string, by: readonly string[], fill: DensifyFillValue) {
    this.#along = along;
    this.#by = by;
    this.#fill = fill;
  }

  plan(from: Table) {
    validateDensifyColumns(from, this.#along, this.#by);
    const names = from.names;
    const plan = publishBoundInMemoryPlan({
      source: { external_table: { name: 'series', alias: null } },
      operations: [
        {
          densify: {
            along: names.indexOf(this.#along),
            by: this.#by.map((name) => names.indexOf(name)),
            fill: this.#fill,
          },
        },
      ],
    });
    const { time, ordering } = from.meta;
    return {
      plan,
      tables: new Map([
        [
          'series',
          from.replaceMetadata(
            time === undefined && ordering === undefined ? EMPTY_META : { time, ordering },
            from.columnMeta,
          ),
        ],
      ]),
      finish: (result: Table): Table => {
        const meta =
          from.meta.ordering === result.meta.ordering
            ? from.meta
            : { ...from.meta, ordering: result.meta.ordering };
        return result.replaceMetadata(meta, from.columnMeta);
      },
    };
  }
}
