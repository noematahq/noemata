import { InternedMark, type InternedHolder } from '../interned_mark.ts';
import { QueryNodeBase } from '../query_node_base.ts';

/**
 * A mark that counts what it visits, for tests and benchmarks. A release
 * runs with a plain `InternedMark`, which counts nothing.
 */
export class RecordingInternedMark extends InternedMark {
  /** The references to query nodes that the mark followed, with those to a node it had visited. */
  references = 0;
  /** The holders outside the query grammar that the mark entered: tier nodes, and each visit of another holder. */
  holders = 0;
  /**
   * The values that the mark met and could not enter, by class name, with
   * `Function` for a function. A kept value that holds a node in one of them
   * is released while it is held, so a test asserts that the record is empty.
   */
  readonly unenteredValues = new Map<string, number>();

  override node(node: QueryNodeBase<string, unknown>): void {
    this.references++;
    if (node.isObjectNode && !QueryNodeBase.markedIn(node, this)) {
      this.holders++;
    }
    super.node(node);
  }

  override holder(holder: InternedHolder): void {
    this.holders++;
    super.holder(holder);
  }

  protected override unentered(value: object): void {
    const name = typeof value === 'function' ? 'Function' : value.constructor.name;
    this.unenteredValues.set(name, (this.unenteredValues.get(name) ?? 0) + 1);
  }

  /** {@link unenteredValues} as a plain object, for an assertion. */
  get unenteredCounts(): Record<string, number> {
    return Object.fromEntries(this.unenteredValues);
  }
}
