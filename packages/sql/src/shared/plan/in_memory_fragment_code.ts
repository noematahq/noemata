import type { InMemoryExpression, InMemoryFragmentCompilations } from './query_plan.ts';

/**
 * The typed code of one fragment for one set of argument types: the body
 * over the arguments, its effects apart from those of the arguments, and
 * the closure the executor compiles it to on first use, which every use of
 * the code shares. A value identity writes a function as `null`, so the
 * identity of the code does not change when it is compiled.
 */
export class InMemoryFragmentCode {
  static #ids = 0;
  /** A private field, so a value identity does not hash it. */
  readonly #id = ++InMemoryFragmentCode.#ids;
  readonly body: InMemoryExpression<number>;
  readonly mayThrow: boolean;
  readonly volatile: boolean;
  compiled: InMemoryFragmentCompilations[keyof InMemoryFragmentCompilations] | null = null;
  /**
   * The content key of this code, kept by the first value identity that asks
   * for it. A private field, so the key is not one of the fields it hashes.
   */
  #key: string | null = null;

  constructor(body: InMemoryExpression<number>, mayThrow: boolean, volatile: boolean) {
    this.body = body;
    this.mayThrow = mayThrow;
    this.volatile = volatile;
  }

  /**
   * A number that no other code of the process has, which identifies the
   * uses of this code in the instruction keys of an execution.
   */
  get id(): number {
    return this.#id;
  }

  /**
   * The content key of this code, which `hash` computes on the first call.
   * Every caller passes a hash of the code's fields, which is equal in every
   * value identity, so the uses of the code share one key without hashing
   * the body again.
   */
  key(hash: (code: InMemoryFragmentCode) => string): string {
    return (this.#key ??= hash(this));
  }
}
