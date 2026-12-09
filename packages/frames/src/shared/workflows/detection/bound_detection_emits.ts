import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { QueryBuilder } from '@noemata/sql/query_node.ts';
import type { ComposedEmitProps } from '@noemata/frames-schema/effects/composed_emit.ts';
import {
  fixedSourcedEmit,
  markSourcedEmit,
  uncachedSourcedEmit,
  type EmitSourceItems,
  type SourcedEmit,
} from '../../effects/prepared_emit.ts';
import {
  combineDetectionEmits,
  markCombinedDetectionEmits,
  type CombinedDetectionEmits,
} from './combine_detection_emits.ts';
import { DetectionEmitProps } from './detection_emit_props.ts';
import type { BoundEmitSource } from './detection_emit_source.ts';

/**
 * The emit statements of one emit site over the emit source of one table:
 * one statement per emit, and the combined projection of a site whose
 * emits share their rows. A site with a combined projection builds the
 * separate statements on their first read, which a run makes when the
 * combined projection fails, and keeps them.
 */
export class BoundDetectionEmits implements InternedHolder {
  /** The table's columns, in order, which the statements read. */
  readonly columns: readonly string[];
  /** The number of emits of the site. */
  readonly size: number;
  /** The combined projection, or null when the site has one emit or row controls require separate queries. */
  readonly combined: CombinedDetectionEmits | null;
  readonly #items: EmitSourceItems;
  /** The builders of a site that a detection instance keeps; `null` for a site that a run builds with uncached nodes. */
  readonly #build: QueryBuilder | null;
  readonly #kept: boolean;
  /** The separate statements, or the props they are built from until {@link prepared} builds them. */
  #separate: readonly SourcedEmit[] | DetectionEmitProps;

  /**
   * The statements of `props` over `source`. With `build`, the statements
   * have the nodes of those builders and, with `kept`, are instance
   * statements (`fixedSourcedEmit`); with `null`, they are uncached.
   */
  constructor(
    source: BoundEmitSource,
    props: DetectionEmitProps,
    build: QueryBuilder | null,
    kept: boolean,
  ) {
    this.columns = source.columns;
    this.#items = source.items;
    this.#build = build;
    this.#kept = kept;
    const site = props.over(source.columns);
    this.size = site.length;
    this.combined = combineDetectionEmits(site, source.items, (emit, items) =>
      sourcedEmit(build, kept, emit, items),
    );
    this.#separate = this.combined === null ? sourcedEmits(build, kept, site, source.items) : props;
  }

  /** One statement per emit of the site, in order. */
  get prepared(): readonly SourcedEmit[] {
    const separate = this.#separate;
    if (!(separate instanceof DetectionEmitProps)) {
      return separate;
    }
    const prepared = sourcedEmits(
      this.#build,
      this.#kept,
      separate.over(this.columns),
      this.#items,
    );
    this.#separate = prepared;
    return prepared;
  }

  /** Passes the source items, the separate statements or their props, and the combined projection to `mark`. */
  markInterned(mark: InternedMark): void {
    mark.node(this.#items);
    const separate = this.#separate;
    if (separate instanceof DetectionEmitProps) {
      mark.holder(separate);
    } else {
      for (const emit of separate) {
        markSourcedEmit(emit, mark);
      }
    }
    if (this.combined !== null) {
      markCombinedDetectionEmits(this.combined, mark);
    }
  }
}

/** {@link sourcedEmit} of each emit of `site`. */
function sourcedEmits(
  build: QueryBuilder | null,
  kept: boolean,
  site: readonly ComposedEmitProps[],
  items: EmitSourceItems,
): readonly SourcedEmit[] {
  return site.map((emit) => sourcedEmit(build, kept, emit, items));
}

/** The statement of `emit` over `items`: see {@link BoundDetectionEmits}. */
function sourcedEmit(
  build: QueryBuilder | null,
  kept: boolean,
  emit: ComposedEmitProps,
  items: EmitSourceItems,
): SourcedEmit {
  return build === null
    ? uncachedSourcedEmit(emit, items)
    : fixedSourcedEmit(build, emit, items, kept);
}
