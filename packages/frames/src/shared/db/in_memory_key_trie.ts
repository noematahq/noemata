/**
 * Indexes multi-column keys by their cells with one `Map` per distinct key
 * prefix. A key of one column needs a single `Map`. Cells compare as `Map`
 * keys (SameValueZero), so callers pass cells in the form that gives the
 * equality they need. An instance belongs to one operator execution.
 */
export class InMemoryKeyTrie {
  readonly #width: number;
  /** The level of the first cell; `null` until a key is added. */
  #root: Map<unknown, unknown> | null = null;

  /** `width` is the number of cells in a key and at least 1. */
  constructor(width: number) {
    this.#width = width;
  }

  /**
   * Returns the map keyed by the last cell for the prefix in `cells`. With
   * `add`, missing maps are created; without it, returns `null` when the prefix
   * has no map.
   */
  leaf(cells: readonly unknown[], add: true): Map<unknown, number>;
  leaf(cells: readonly unknown[], add: false): Map<unknown, number> | null;
  leaf(cells: readonly unknown[], add: boolean): Map<unknown, number> | null {
    let node = this.#root;
    if (node === null) {
      if (!add) {
        return null;
      }
      node = this.#root = new Map();
    }
    for (let index = 0; index < this.#width - 1; index += 1) {
      let child = node.get(cells[index]) as Map<unknown, unknown> | undefined;
      if (child === undefined) {
        if (!add) {
          return null;
        }
        child = new Map();
        node.set(cells[index], child);
      }
      node = child;
    }
    return node as Map<unknown, number>;
  }
}
