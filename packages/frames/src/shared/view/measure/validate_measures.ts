import { escapePointerSegment } from '@noemata/cwd/json';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { viewMeasureOf } from '@noemata/frames-schema/view/measure/measure_node.ts';
import type { DocumentIssue } from '../../store/frame_store_errors.ts';
import { type ViewScalarNode, ViewMeasureScalarNode } from '../model/view_scalar_node.ts';
import type { ViewNode } from '../model/view_node.ts';
import type { ViewRelationTimeseries } from '../model/view_relation_node.ts';
import type { MeasureShape } from './measure_requirements.ts';
import { measureRequirements, measureScalarNames } from './measure_requirements.ts';
import { counterNamed, scalarMeasure } from './measure_scalars.ts';

/** Doc section covering what a table must declare for a measure. */
const MEASURES_DOC = '@frames/@noemata/docs/frames/measures.md';

/**
 * The fields of a view relation or parameterized relation that decide whether it can lower a
 * measure.
 */
export interface MeasureTable {
  timestamp?: QueryExpressionNode | undefined;
  timeseries?: ViewRelationTimeseries | undefined;
  scalars: ReadonlyMap<string, ViewScalarNode>;
}

/**
 * Author-time errors for a view's measures.
 *
 * These are the checks an engine would otherwise discover only when it lowers
 * the measure — by which point the frame is already rendering, so the author
 * sees a failed panel rather than a reason. Every check here is structural
 * (what the table declares, what a `rate` points at), so it needs no dialect
 * and runs in plain validation: `noemata validate`, `--files`, the frame-edit
 * hook.
 *
 * An engine drops a measure that fails one of these rather than refusing the
 * whole view, so a bad measure costs the panels that read it and nothing else.
 */
export function validateViewMeasures(view: ViewNode): DocumentIssue[] {
  const issues: DocumentIssue[] = [];
  for (const [tableName, table] of view.relations) {
    for (const [name, definition] of table.scalars) {
      if (!(definition instanceof ViewMeasureScalarNode)) {
        continue;
      }
      const measure = viewMeasureOf(definition.measure);
      // A measure the frame authored is located in its document; one inherited
      // from an imported frame is reported with the table.
      const pointer = view.document.definitionNode.view.authors(definition.measure)
        ? definition.measure.body.measure.pointer
        : `/view/tables/${escapePointerSegment(tableName)}`;
      const report = (message: string): void => {
        issues.push({ kind: 'view_measure_unlowerable', pointer, message });
      };
      const needs = measureRequirements(measure);

      if ('sli' in measure) {
        for (const component of ['good', 'total'] as const) {
          const reference = measure.sli[component];
          const target = scalarMeasure(table.scalars.get(reference));
          if (target === undefined || !('counter' in target)) {
            report(
              `SLI "${name}" ${component} must reference a counter measure on table "${tableName}". See ${MEASURES_DOC}.`,
            );
          } else if (!isMeasureLowerable(table, reference, target)) {
            report(
              `SLI "${name}" ${component} references counter "${reference}", which this table cannot evaluate. See ${MEASURES_DOC}.`,
            );
          }
        }
      }

      if ((needs.seriesKey || needs.sampleTime) && table.timeseries === undefined) {
        report(
          `Measure "${name}" reads across a series' samples, but table "${tableName}" is a ` +
            `\`table\`, not a \`timeseries\` — it declares no \`identity\`. Declare the table as ` +
            `\`{ "timeseries": { "identity": [...], "timestamp": "..." } }\`, or move the measure ` +
            `to a table that is one. See ${MEASURES_DOC}.`,
        );
      }
      if (needs.sampleTime && table.timestamp === undefined) {
        report(
          `Measure "${name}" orders a series' samples, but table "${tableName}" declares no ` +
            `\`timestamp\`. See ${MEASURES_DOC}.`,
        );
      }
      if (needs.rateTarget !== undefined) {
        const scalar = table.scalars.get(needs.rateTarget);
        const target = scalarMeasure(scalar);
        if (scalar === undefined) {
          report(
            `Rate "${name}" reads "${needs.rateTarget}", which table "${tableName}" does not ` +
              `define. A rate divides its counter's own rows, so the two must reach the same ` +
              `table. See ${MEASURES_DOC}.`,
          );
        } else if (target === undefined || !('counter' in target)) {
          report(
            `Rate "${name}" reads "${needs.rateTarget}", which is not a counter measure. ` +
              `See ${MEASURES_DOC}.`,
          );
        }
      }
      if ('quantile' in measure) {
        const { at } = measure.quantile;
        if (!(at >= 0 && at <= 1)) {
          report(
            `Quantile "${name}" cuts at ${at}, which is not a probability — \`at\` is in [0, 1], ` +
              `so p95 is \`0.95\`. Outside that range no bucket can hold the rank and the ` +
              `reading is blank. See ${MEASURES_DOC}.`,
          );
        }
      }
      if (needs.distributionTarget !== undefined) {
        const kind = Object.keys(measure)[0];
        const scalar = table.scalars.get(needs.distributionTarget);
        const target = scalarMeasure(scalar);
        if (scalar === undefined) {
          report(
            `Reading "${name}" reads "${needs.distributionTarget}", which table "${tableName}" ` +
              `does not define. A ${kind} folds its distribution's own rows, so the two must ` +
              `reach the same table. See ${MEASURES_DOC}.`,
          );
        } else if (target === undefined || !('distribution' in target)) {
          report(
            `Reading "${name}" reads "${needs.distributionTarget}", which is not a distribution ` +
              `measure. See ${MEASURES_DOC}.`,
          );
        } else if (
          needs.distributionField !== undefined &&
          target.distribution[needs.distributionField] === undefined
        ) {
          report(
            `Reading "${name}" needs the \`${needs.distributionField}\` of distribution ` +
              `"${needs.distributionTarget}", which does not declare one — a ${kind} reads that ` +
              `column, not the buckets. Add \`"${needs.distributionField}": "<column>"\` to it. ` +
              `See ${MEASURES_DOC}.`,
          );
        }
      }
      for (const derived of measureScalarNames(name, measure, tableShape(table))) {
        // A helper silently overwriting an authored scalar would change what
        // that name means for every query on the table.
        if (derived !== name && table.scalars.has(derived)) {
          report(
            `Measure "${name}" derives a scalar named "${derived}", which table ` +
              `"${tableName}" already defines. Rename one of the two.`,
          );
        }
      }
    }
  }
  return issues;
}

/** The lowering branches a table's shape decides, for {@link measureScalarNames}. */
export function tableShape(table: Pick<MeasureTable, 'timeseries' | 'scalars'>): MeasureShape {
  return {
    hasStart: table.timeseries?.accumulationStart !== undefined,
    temporalityOf: (scalarName) => counterNamed(table.scalars, scalarName)?.temporality,
  };
}

/** Whether a table can lower `measure` — the engine's half of the same rules. */
export function isMeasureLowerable(
  table: MeasureTable,
  name: string,
  measure: Parameters<typeof measureRequirements>[0],
): boolean {
  const needs = measureRequirements(measure);
  if ('sli' in measure) {
    for (const reference of [measure.sli.good, measure.sli.total]) {
      const target = scalarMeasure(table.scalars.get(reference));
      if (
        target === undefined ||
        !('counter' in target) ||
        !isMeasureLowerable(table, reference, target)
      ) {
        return false;
      }
    }
  }
  if ((needs.seriesKey || needs.sampleTime) && table.timeseries === undefined) {
    return false;
  }
  if (needs.sampleTime && table.timestamp === undefined) {
    return false;
  }
  if (needs.rateTarget !== undefined) {
    if (counterNamed(table.scalars, needs.rateTarget) === undefined) {
      return false;
    }
  }
  if (needs.distributionTarget !== undefined) {
    const target = scalarMeasure(table.scalars.get(needs.distributionTarget));
    if (target === undefined || !('distribution' in target)) {
      return false;
    }
    // A reading is an expression over helpers the distribution emits, so a
    // distribution the table cannot lower leaves it referencing names that were
    // never created. Drop the reading with it rather than emitting a dangling one.
    if (!isMeasureLowerable(table, needs.distributionTarget, target)) {
      return false;
    }
    if (
      needs.distributionField !== undefined &&
      target.distribution[needs.distributionField] === undefined
    ) {
      return false;
    }
  }
  return measureScalarNames(name, measure, tableShape(table)).every(
    (derived) => derived === name || !table.scalars.has(derived),
  );
}
