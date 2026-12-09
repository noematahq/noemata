import type { SLIMeasure } from '@noemata/frames-schema/view/measure/measure.ts';
import type { ResolvedDetectionBurnRate } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import { scalarMeasure } from '../../view/measure/measure_scalars.ts';
import { isMeasureLowerable, type MeasureTable } from '../../view/measure/validate_measures.ts';

/** Resolves a detector's SLI against its declared source table, one of `tables`, without metadata queries. */
export function resolveBurnRateSLI(
  detection: Pick<ResolvedDetectionBurnRate, 'from' | 'sli'>,
  tables: ReadonlyMap<string, MeasureTable>,
): SLIMeasure {
  const table = tables.get(detection.from);
  const measure = scalarMeasure(table?.scalars.get(detection.sli));
  if (table === undefined || measure === undefined || !('sli' in measure)) {
    throw new DetectionConfigError(
      `burn_rate.sli must name an SLI measure on view table "${detection.from}"; received "${detection.sli}".`,
    );
  }
  if (!isMeasureLowerable(table, detection.sli, measure)) {
    throw new DetectionConfigError(
      `SLI "${detection.sli}" cannot be evaluated on table "${detection.from}".`,
    );
  }
  return measure.sli;
}
