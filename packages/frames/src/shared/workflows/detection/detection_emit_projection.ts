import type { InternedMark, MarkedFields, MarkedVariants } from '@noemata/sql/interned_mark.ts';
import type { QueryBuilder } from '@noemata/sql/query_node.ts';
import type { Table } from '@noemata/table/table.ts';
import type { DetectionKind } from './detection_runtime_settings.ts';
import { BoundDetectionEmits } from './bound_detection_emits.ts';
import type { DetectionEmitProps } from './detection_emit_props.ts';
import {
  expectEmitColumns,
  uncachedEmitSource,
  type DetectionEmitSource,
} from './detection_emit_source.ts';

/**
 * The `@expr/emit` projections of one emit site of a detection, such as its
 * settled emits or one alert record. External variant: `bound` holds the
 * statements a detection instance builds when it is constructed, over the
 * columns it knows; `fromData` is a site over a table whose columns come
 * from data, such as an extract that selects `*`, and each run builds the
 * statements of its table.
 */
export type DetectionEmits =
  | { readonly bound: BoundDetectionEmits }
  | {
      readonly fromData: {
        readonly kind: DetectionKind;
        readonly alerting: boolean;
        readonly props: DetectionEmitProps;
      };
    };

/** Passes the props of an emit site from data to `mark`. The kind and `alerting` hold no node. */
function markEmitsFromData(
  {
    props,
  }: MarkedFields<
    Extract<DetectionEmits, { fromData: unknown }>['fromData'],
    { kind: 'skip'; alerting: 'skip'; props: 'mark' }
  >,
  mark: InternedMark,
): void {
  mark.holder(props);
}

/** Passes the statements of a bound site, or the props of a site from data, to `mark`. */
export function markDetectionEmits(
  emits: MarkedVariants<DetectionEmits, { bound: 'mark'; fromData: 'mark' }>,
  mark: InternedMark,
): void {
  if ('bound' in emits) {
    mark.holder(emits.bound);
  } else {
    markEmitsFromData(emits.fromData, mark);
  }
}

/**
 * The emits of `props` over `source`. A bound source builds the emit
 * statements now with `build`, the builders of the workflow, so every run
 * and every workflow of one frame store with the same props reads the same
 * nodes. With `kept`, the detect step keeps the detection instance node that
 * holds the emits across runs, and each statement is an instance statement,
 * which keeps its compiles.
 */
export function detectionEmits(
  build: QueryBuilder,
  source: DetectionEmitSource,
  props: DetectionEmitProps,
  kept: boolean,
): DetectionEmits {
  if (!('bound' in source)) {
    return { fromData: { ...source.fromData, props } };
  }
  return { bound: new BoundDetectionEmits(source.bound, props, build, kept) };
}

/**
 * The emit statements of `emits` over `table`. Throws a `TypeError` when
 * `table` has other columns than a bound site. A site from data builds the
 * statements of `table`'s columns with uncached nodes.
 */
export function detectionEmitsOver(emits: DetectionEmits, table: Table): BoundDetectionEmits {
  if ('bound' in emits) {
    expectEmitColumns(emits.bound.columns, table);
    return emits.bound;
  }
  const { props } = emits.fromData;
  return new BoundDetectionEmits(uncachedEmitSource(emits.fromData, table), props, null, false);
}
