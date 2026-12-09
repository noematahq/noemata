import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import type { ComposedEmitProps } from '@noemata/frames-schema/effects/composed_emit.ts';
import type { EmitChildPlan } from '../../effects/emit_plan.ts';
import { freezeEmitChildren } from '../../effects/immutable_emit_children.ts';
import {
  markSourcedEmit,
  type EmitSourceItems,
  type SourcedEmit,
} from '../../effects/prepared_emit.ts';
import { layerDetectionEmit } from './detection_emit_layering.ts';

/** One projection with separate instruction groups for the original deliveries. */
export interface CombinedDetectionEmits {
  projection: SourcedEmit;
  children: readonly (readonly EmitChildPlan[])[];
}

/** Passes the projection of `combined` to `mark`. The children are child plans, which hold no node. */
export function markCombinedDetectionEmits(
  { projection }: MarkedFields<CombinedDetectionEmits, { projection: 'mark'; children: 'skip' }>,
  mark: InternedMark,
): void {
  markSourcedEmit(projection, mark);
}

/**
 * Combine emits that project the same rows, preserving each child's
 * predicate and context, into one projection that `prepare` builds over
 * `source`. Returns `null` for fewer than two emits or an emit with row
 * controls.
 */
export function combineDetectionEmits(
  props: readonly ComposedEmitProps[],
  source: EmitSourceItems,
  prepare: (props: ComposedEmitProps, source: EmitSourceItems) => SourcedEmit,
): CombinedDetectionEmits | null {
  if (props.length < 2) {
    return null;
  }
  const groups = [];
  for (const emit of props) {
    const base =
      'multi' in emit
        ? emit.multi
        : 'log' in emit
          ? emit.log
          : 'metric_sum' in emit
            ? emit.metric_sum
            : 'metric_gauge' in emit
              ? emit.metric_gauge
              : emit.metric_histogram;
    // A SQL row filter can prevent expression errors on excluded rows. Keep it
    // at its original boundary, along with ordering and limits.
    if (base.where !== undefined || base.order_by !== undefined || base.limit !== undefined) {
      return null;
    }
    const flattened = layerDetectionEmit({
      emit,
      detection: {},
      selected: {},
      series: {},
      logDefaults: (log) => log,
    });
    groups.push('multi' in flattened ? flattened.multi.events : [flattened]);
  }
  const projection = prepare({ multi: { events: groups.flat() } }, source);
  let offset = 0;
  const children = groups.map((group) => {
    const start = offset;
    offset += group.length;
    return freezeEmitChildren(projection.children.slice(start, offset));
  });
  return { projection, children };
}
