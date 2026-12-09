import type { InMemoryValueType } from '../plan/in_memory_type.ts';
import type { InMemoryLiteral } from '../plan/query_plan.ts';
import { ParameterReads, type ParameterRead } from './parameter_reads.ts';

/**
 * How the plan reads a statement parameter: as a value of its declared type,
 * which the shared {@link InMemoryValueType} objects identify; as a value
 * typed from the execution's value (`null`); or as a row count.
 */
export type ParameterForm = InMemoryValueType | null | 'count';

/**
 * The execution parameters of one planning. Each statement parameter the
 * plan reads takes the next index in the order planning reads it, once per
 * form it is read in, with its value as the executor reads it in that form.
 * Every read of a value that decides the plan is recorded ({@link read}).
 */
export class PlanParameters {
  /** The values of the statement's parameters, by position. */
  readonly values: readonly unknown[];
  readonly #positions: number[] = [];
  readonly #forms: ParameterForm[] = [];
  readonly #read: InMemoryLiteral[] = [];
  readonly #reads: ParameterRead[] = [];

  constructor(values: readonly unknown[]) {
    this.values = values;
  }

  /**
   * The index of the execution parameter that supplies the statement
   * parameter at `position`, read as `form` with `value`.
   */
  index(position: number, value: InMemoryLiteral, form: ParameterForm): number {
    const positions = this.#positions;
    const forms = this.#forms;
    for (let index = 0; index < positions.length; index++) {
      if (positions[index] === position && forms[index] === form) {
        return index;
      }
    }
    positions.push(position);
    forms.push(form);
    return this.#read.push(value) - 1;
  }

  /** Records a read of a value that decided the plan. */
  read(read: ParameterRead): void {
    this.#reads.push(read);
  }

  /** The execution parameters, by index. */
  parameters(): InMemoryLiteral[] {
    return this.#read;
  }

  /** The reads of the planning, which replay it for other values. */
  reads(): ParameterReads {
    return new ParameterReads(this.#reads, this.#read.length);
  }
}
