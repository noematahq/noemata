import { expectTable } from '../../values/lift.ts';
import type { SetStepStateProps } from '../runtime/set_step_state_compiler.ts';
import type { StagedStateWrite } from '../runtime/step_staging_context.ts';

/**
 * Stages the columns `columns` of the table that flows into it under the
 * run-state key `key`; the table flows on unchanged. The seen set of an
 * identity detection and the state of a value change stage this way.
 */
export class TableStateStaging implements SetStepStateProps {
  readonly #key: string;
  readonly #columns: readonly string[];

  constructor(key: string, columns: readonly string[]) {
    this.#key = key;
    this.#columns = columns;
  }

  state(value: unknown): Record<string, StagedStateWrite> {
    return { [this.#key]: { set: expectTable(value).select(this.#columns) } };
  }

  output(value: unknown): unknown {
    return value;
  }
}
