import type { Observable } from 'rxjs';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { Table } from '@noemata/table/table.ts';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { constantSource } from '../../blocks/runtime/expressions/expression_source.ts';
import type { Stages } from '../../blocks/runtime/expressions/stages.ts';
import {
  NODE_QUERY_SOURCE,
  nodeQueryExpression,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { oneEmission } from '../../blocks/util/one_emission.ts';
import { createEmitProjection } from '../../effects/emit_batch.ts';
import type { SourcedEmit } from '../../effects/prepared_emit.ts';
import type { TriggerContextValue } from '../../effects/trigger_context.ts';
import { expectTable } from '../../values/lift.ts';

export interface DetectionEmitOptions {
  /** Evaluates `expression` in the child slot of `label` and returns the slot's output. */
  evaluate: (label: string, expression: Expression) => Observable<unknown>;
  label: string;
  /** The projection over the emit source of {@link table}, bound to its columns. */
  prepared: SourcedEmit;
  table: Table;
  trigger: TriggerContextValue;
  timerange: Timerange | undefined;
}

/**
 * Runs the detector's source decoration and emit projection as one statement,
 * as a stage of `stages`.
 */
export function projectDetection(stages: Stages, options: DetectionEmitOptions): Observable<Table> {
  const { evaluate, label, prepared, table } = options;
  const run = nodeQueryExpression({
    query: prepared.query,
    tables: [[NODE_QUERY_SOURCE, expr('@expr/raw', constantSource(table))]],
    arguments: prepared.arguments,
  });
  return stages.map([evaluate(label, run)], expectTable, {
    guard: oneEmission(label),
  });
}

/** Projects and sends one detector emission, as a stage of `stages`. */
export function emitDetection(stages: Stages, options: DetectionEmitOptions): Observable<void> {
  const { prepared, trigger, timerange } = options;
  return stages.map([projectDetection(stages, options)], (projected): void => {
    trigger.emit.send({
      projection: createEmitProjection(prepared.children, projected, trigger, timerange),
    });
  });
}
