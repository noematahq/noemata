import { float64, utf8 } from '@uwdata/flechette';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import {
  BASELINE_APPENDED_NAMES,
  type BaselineAppendedName,
  type BaselineModel,
} from '@noemata/frames-schema/blocks/nodes/expressions/baseline/baseline_schema.ts';
import {
  collectSeriesGroups,
  resolveAppendedNames,
  resolveSeriesAxis,
  stripCodec,
} from '../series_input.ts';
import { fitBaseline } from './baseline_models.ts';

const EXPRESSION = '@expr/baseline';
const DEFAULT_BAND = 2;
const DEFAULT_MODEL: BaselineModel = { cycle: {} };

export interface BaselineOptions {
  value: string;
  along?: string;
  by?: readonly string[];
  as?: Readonly<Partial<Record<BaselineAppendedName, string>>>;
  model?: BaselineModel;
  band?: number;
}

/**
 * Model the expectation of `value` along a (time) axis, per `by`
 * series, and annotate the source table with it: every input row
 * passes through unchanged, in its original order, and five columns
 * are appended — `expected`, the corridor `band_low`/`band_high`
 * (expected ± `band` robust σ of the residuals), `residual`
 * (value − expected), and `model`, the {@link fitBaseline model tag}
 * that actually produced the expectation for that row's series. `as`
 * renames the appended columns.
 *
 * The model is fitted from this window's own rows, per series. Rows
 * with a null or non-finite axis or value cell take no part in the fit
 * and keep null appended cells.
 */
export function baseline(from: Table, options: BaselineOptions): Table {
  const along = resolveSeriesAxis(from, options.along, EXPRESSION);
  const outputNames = resolveAppendedNames(from, BASELINE_APPENDED_NAMES, options.as, EXPRESSION);
  const groups = collectSeriesGroups(from, {
    value: options.value,
    along,
    by: options.by,
    expression: EXPRESSION,
  });
  const band = options.band ?? DEFAULT_BAND;
  const model = options.model ?? DEFAULT_MODEL;

  const expected: (number | null)[] = new Array<number | null>(from.numRows).fill(null);
  const bandLow: (number | null)[] = new Array<number | null>(from.numRows).fill(null);
  const bandHigh: (number | null)[] = new Array<number | null>(from.numRows).fill(null);
  const residual: (number | null)[] = new Array<number | null>(from.numRows).fill(null);
  const modelTag: (string | null)[] = new Array<string | null>(from.numRows).fill(null);

  for (const group of groups) {
    if (group.rows.length === 0) {
      continue;
    }
    const fit = fitBaseline(group, model);
    const halfWidth = band * fit.scale;
    for (let index = 0; index < group.rows.length; index += 1) {
      const row = group.rows[index];
      const value = fit.expected[index];
      expected[row] = value;
      bandLow[row] = value - halfWidth;
      bandHigh[row] = value + halfWidth;
      residual[row] = group.y[index] - value;
      modelTag[row] = fit.model;
    }
  }

  // Expectation, corridor, and residual are in the value column's own
  // units, so they inherit its presentation meta (codec stripped — they
  // are plain derived floats).
  const valueMeta = stripCodec(from.columnMeta[options.value]);
  const columns: [string, Column][] = from.names.map((name) => [name, from.getChild(name)]);
  const cells = [expected, bandLow, bandHigh, residual];
  cells.forEach((values, index) => {
    columns.push([outputNames[index], Column.fromArray(values, float64(), valueMeta)]);
  });
  columns.push([outputNames[cells.length], Column.fromArray(modelTag, utf8(), undefined)]);

  return Table.fromColumns(columns, from.meta);
}
