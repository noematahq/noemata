/**
 * The branches of one recorded decision: a value for each outcome the
 * decision had, most recent first. At most `limit` branches are kept, and
 * adding another drops the oldest.
 */
export class DecisionBranches<O, V> {
  readonly #limit: number;
  readonly #same: (left: O, right: O) => boolean;
  #branches: readonly { outcome: O; value: V }[] = [];

  /** `same` compares two outcomes; outcomes are compared by identity when it is omitted. */
  constructor(limit: number, same: (left: O, right: O) => boolean = Object.is) {
    this.#limit = limit;
    this.#same = same;
  }

  /** The value of the branch for `outcome`, or `undefined` when no branch has that outcome. */
  get(outcome: O): V | undefined {
    return this.#branches.find((branch) => this.#same(branch.outcome, outcome))?.value;
  }

  /** Adds the branch for `outcome` with `value` and returns `value`. */
  add(outcome: O, value: V): V {
    this.#branches = [{ outcome, value }, ...this.#branches].slice(0, this.#limit);
    return value;
  }
}
