import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { ComposedEmitProps } from '@noemata/frames-schema/effects/composed_emit.ts';

/**
 * The emit props of a detection emit site. An emit site from data keeps the
 * object across runs (`DetectionEmits`), and a site with a combined
 * projection keeps it until it builds its separate statements
 * (`BoundDetectionEmits`), so the values with query nodes that the props
 * read are a field, `held`, which a mark of the interned nodes visits.
 */
export class DetectionEmitProps implements InternedHolder {
  readonly #held: unknown;
  readonly #over: (columns: readonly string[]) => readonly ComposedEmitProps[];

  /** `over` gives the props over the columns of a table; `held` is every value with query nodes that it reads. */
  constructor(held: unknown, over: (columns: readonly string[]) => readonly ComposedEmitProps[]) {
    this.#held = held;
    this.#over = over;
  }

  /** The emit props over a table with the columns `columns`. */
  over(columns: readonly string[]): readonly ComposedEmitProps[] {
    return this.#over(columns);
  }

  /** Passes the held values to `mark`. */
  markInterned(mark: InternedMark): void {
    mark.value(this.#held);
  }
}
