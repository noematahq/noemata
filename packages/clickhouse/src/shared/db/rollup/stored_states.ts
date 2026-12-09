import type { DefinitionKeys } from '@noemata/frames/shared/db/resources/definition_keys.ts';
import { structuralKey } from '@noemata/sql/compile/with_entries.ts';
import type { RollupColumn, RollupColumnMerge } from './rollup_measure_plan.ts';

/** The encoding of a merge that the ledger records beside each state. */
export function mergeEncoding(merge: RollupColumnMerge): string {
  return JSON.stringify(merge);
}

/**
 * The keys by which a rollup compares a planned state with the states it
 * stores: the merge encoding and the definition key of the insert over the
 * source table's physical columns, so a state over a scalar name and one over
 * that scalar's definition have the same key. An insert that does not expand,
 * or a table whose spec does not compile (`keys` is `undefined`), is keyed by
 * its structural key in a form no definition key takes.
 */
export class StateKeys {
  readonly #keys: DefinitionKeys | undefined;

  constructor(keys: DefinitionKeys | undefined) {
    this.#keys = keys;
  }

  /** The key of a state with the merge and insert of `column`. */
  key(column: Pick<RollupColumn, 'merge' | 'insert'>): string {
    const { insert } = column;
    const definition = this.#keys?.key(insert);
    return `${mergeEncoding(column.merge)}\u0000${definition ?? `\u0001${structuralKey(insert)}`}`;
  }
}
