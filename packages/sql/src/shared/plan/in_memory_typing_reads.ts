import { literalValueType, sameValueTypeKind, type InMemoryValueType } from './in_memory_type.ts';
import type { InMemoryLiteral } from './query_plan.ts';

/**
 * What the typing of a statement plan read from the values of its execution
 * parameters: the value type of each value hole that it typed from the
 * hole's value, and the value of each parameter that a type rule read as an
 * option. Another typing of the plan against the same input schemas, with
 * parameters that give these holes the same types and these options the same
 * values, gives the same typed plan. For a hole whose type the typing read
 * only by kind and nullability, such as an `IN` item, the kind and
 * nullability must match; integer width can differ. The typed plan reads
 * every other parameter value at execution.
 */
export class InMemoryTypingReads {
  /** The index of each value hole typed from its value. */
  readonly #holes: readonly number[];
  /** The value type of each hole of {@link #holes}, by position. */
  readonly #types: readonly InMemoryValueType[];
  /** Whether the typing read only the kind of each hole of {@link #holes}, by position. */
  readonly #kindOnly: readonly boolean[];
  /** The index of each parameter that a type rule read as an option. */
  readonly #options: readonly number[];
  /** The value of each parameter of {@link #options}, by position. */
  readonly #values: readonly InMemoryLiteral[];

  /**
   * The reads of the holes `holes` and the options `options` of a typing
   * with `parameters`; `kinds` names the parameters whose type the typing
   * read only as a kind and a nullability.
   */
  constructor(
    holes: readonly number[],
    options: readonly number[],
    parameters: readonly InMemoryLiteral[],
    kinds: readonly number[],
  ) {
    this.#holes = holes;
    this.#types = holes.map((index) => literalValueType(parameters[index]!));
    this.#kindOnly = holes.map((index) => kinds.includes(index));
    this.#options = options;
    this.#values = options.map((index) => parameters[index]!);
  }

  /**
   * Whether `parameters` give each hole its recorded value type, or its
   * recorded kind for a hole whose kind the typing read, and each option its
   * recorded value.
   */
  matches(parameters: readonly InMemoryLiteral[]): boolean {
    const holes = this.#holes;
    const types = this.#types;
    const kindOnly = this.#kindOnly;
    for (let index = 0; index < holes.length; index++) {
      const type = literalValueType(parameters[holes[index]!]!);
      // `literalValueType` returns shared type objects, so equal types are one object.
      if (
        type !== types[index] &&
        !(kindOnly[index] === true && sameValueTypeKind(type, types[index]!))
      ) {
        return false;
      }
    }
    const options = this.#options;
    const values = this.#values;
    for (let index = 0; index < options.length; index++) {
      if (!Object.is(parameters[options[index]!], values[index])) {
        return false;
      }
    }
    return true;
  }
}
