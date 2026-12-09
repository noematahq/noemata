import type {
  ComposedEmitKind,
  ComposedEmitProps,
  ComposedEmitRowContext,
  ComposedEmitValue,
  ComposedLogEmit,
} from '@noemata/frames-schema/effects/composed_emit.ts';
import { ALERT_LEVEL_SEVERITY } from '@noemata/frames-schema/workflows/records/record_severity.ts';
import type { DetectionBase } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { DETECTION_LEVEL_COLUMN } from './detection_columns.ts';

/** An `attributes` field only when there is at least one entry. */
export function emitAttributeMap(
  entries: Record<string, ComposedEmitValue>,
): { attributes: Record<string, ComposedEmitValue> } | undefined {
  return Object.keys(entries).length > 0 ? { attributes: entries } : undefined;
}

export interface DetectionEmitLayering {
  emit: ComposedEmitProps;
  detection: Pick<DetectionBase, 'attributes' | 'resource_attributes'>;
  /** Output columns folded as record attributes on log children, as column reads. */
  selected: Record<string, ComposedEmitValue>;
  /**
   * Group columns folded as data-point attributes on metric children — the
   * series identity of a recording detector, and nothing more: any other output
   * column (the reading itself, the machine's fields) would fork the series
   * per value.
   */
  series: Record<string, ComposedEmitValue>;
  /**
   * The variant's row-time default, applied to log children that author no
   * `time`. Metric children never inherit it: their `time` defaults to the
   * occurrence window's end, and an authored per-row time requires
   * `start_time` — a folded default must not trigger that requirement.
   */
  time?: ComposedEmitValue;
  /** Per-log-child record defaults (severity, body, id, and the variant stamps). */
  logAttributes?: (
    attributes: Record<string, ComposedEmitValue>,
  ) => Record<string, ComposedEmitValue>;
  logDefaults: (authored: ComposedLogEmit) => ComposedLogEmit;
}

/**
 * The §5 layering, folded per child: the folded columns land under the
 * detection-level maps, the emit-level (`multi` base) maps, and the child's
 * own maps, later layers winning per key. Every map lands fully merged on
 * each child — the returned `multi` base keeps only the row-set controls —
 * so the emit plan's own base/child merge re-applies values the children
 * already carry.
 */
export function layerDetectionEmit(layering: DetectionEmitLayering): ComposedEmitProps {
  const { emit } = layering;
  if (!('multi' in emit)) {
    // A standalone emit is its own base: the row controls it carries pass
    // through the child fold untouched.
    return layerChild(emit, {}, layering);
  }
  const base = emit.multi;
  return {
    multi: {
      ...(base.where !== undefined && { where: base.where }),
      ...(base.order_by !== undefined && { order_by: base.order_by }),
      ...(base.limit !== undefined && { limit: base.limit }),
      events: base.events.map((event) => layerChild(event, base, layering)),
    },
  };
}

function layerChild(
  kind: ComposedEmitKind,
  base: ComposedEmitRowContext,
  layering: DetectionEmitLayering,
): ComposedEmitKind {
  const context = <T extends ComposedEmitRowContext>(
    child: T,
    folded: Record<string, ComposedEmitValue>,
    defaultTime: ComposedEmitValue | undefined,
    enrich = false,
  ): T => {
    const authoredResource =
      layering.detection.resource_attributes !== undefined ||
      base.resource_attributes !== undefined ||
      base.service_name !== undefined ||
      child.resource_attributes !== undefined ||
      child.service_name !== undefined;
    return {
      ...child,
      ...(child.time === undefined && base.time !== undefined && { time: base.time }),
      ...(child.time === undefined &&
        base.time === undefined &&
        defaultTime !== undefined && { time: defaultTime }),
      ...emitAttributeMap({
        ...(enrich && layering.logAttributes !== undefined
          ? layering.logAttributes({ ...folded, ...layering.detection.attributes })
          : { ...folded, ...layering.detection.attributes }),
        ...base.attributes,
        ...child.attributes,
      }),
      ...(authoredResource && {
        resource_attributes: {
          ...layering.detection.resource_attributes,
          ...base.resource_attributes,
          ...(base.service_name !== undefined && { 'service.name': base.service_name }),
          ...child.resource_attributes,
          ...(child.service_name !== undefined && { 'service.name': child.service_name }),
        },
      }),
    };
  };

  if ('log' in kind) {
    return { log: layering.logDefaults(context(kind.log, layering.selected, layering.time, true)) };
  }
  if ('metric_sum' in kind) {
    return { metric_sum: context(kind.metric_sum, layering.series, undefined) };
  }
  if ('metric_gauge' in kind) {
    return { metric_gauge: context(kind.metric_gauge, layering.series, undefined) };
  }
  return { metric_histogram: context(kind.metric_histogram, layering.series, undefined) };
}

/**
 * The default severity of a level-stamped row: the level's severity, `info`
 * when the row has none — a per-row lookup in memory, through the same
 * exported table the alert machine uses.
 */
export function levelSeverity(): ComposedLogEmit['severity'] {
  return {
    lookup: { column: DETECTION_LEVEL_COLUMN, values: ALERT_LEVEL_SEVERITY, fallback: 'info' },
  };
}
