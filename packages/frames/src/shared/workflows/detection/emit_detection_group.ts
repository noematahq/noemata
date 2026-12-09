import type { Observable } from 'rxjs';
import type { Table } from '@noemata/table/table.ts';
import { constantSource, deferSource } from '../../blocks/runtime/expressions/expression_source.ts';
import type { Stages } from '../../blocks/runtime/expressions/stages.ts';
import { createEmitProjection } from '../../effects/emit_batch.ts';
import { runEffect } from '../../effects/run_effect.ts';
import { reportEmitFailure } from '../../effects/report_emit_failure.ts';
import { BlockSuspendSignal } from '../../blocks/runtime/engine_errors.ts';
import { PreviewStop } from '../../effects/preview_stop.ts';
import type { BoundDetectionEmits } from './bound_detection_emits.ts';
import { emitDetection, projectDetection, type DetectionEmitOptions } from './emit_detection.ts';

/**
 * Share a SQL projection while keeping each original delivery and its failure
 * independent, as a stage of `stages`. The separate statements of `emits`
 * are read only when there is no combined projection or it fails.
 */
export function emitDetectionGroup(
  stages: Stages,
  options: Omit<DetectionEmitOptions, 'prepared'> & { emits: BoundDetectionEmits },
): Observable<void> {
  const { emits, trigger, timerange } = options;
  const { combined } = emits;
  if (emits.size === 0) {
    return constantSource(undefined);
  }
  const effect = (execute: () => Observable<unknown>) =>
    runEffect(stages, execute, {
      label: '@expr/detect: the emit',
      signal: trigger.signal,
      failure: { report: () => reportEmitFailure(trigger) },
    });
  const separate = (): Observable<void> =>
    stages.map<void, void>(
      emits.prepared.map((projection, index) =>
        effect(() =>
          emitDetection(stages, {
            ...options,
            label: `${options.label}:${index}`,
            prepared: projection,
          }),
        ),
      ),
      () => undefined,
    );
  if (combined === null) {
    return separate();
  }
  const projected = stages.map(
    [
      deferSource(() => {
        trigger.signal.throwIfAborted();
        return projectDetection(stages, { ...options, prepared: combined.projection });
      }),
    ],
    (table): Table | null => table,
    {
      catchError: (error: unknown) => {
        trigger.signal.throwIfAborted();
        if (BlockSuspendSignal.is(error) || PreviewStop.is(error)) {
          throw error;
        }
        // Nothing has been sent. Separate projections preserve partial success
        // when one of the original expressions fails.
        return null;
      },
    },
  );
  return stages.switchMap([projected], (table) =>
    table === null
      ? separate()
      : stages.map<void, void>(
          combined.children.map((children) =>
            effect(() => {
              trigger.emit.send({
                projection: createEmitProjection(children, table, trigger, timerange),
              });
              return constantSource(undefined);
            }),
          ),
          () => undefined,
        ),
  );
}
