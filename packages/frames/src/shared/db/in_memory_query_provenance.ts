import { textParameters, type EnginePlan } from './engine_plan.ts';
import type { DBDriver } from './db_driver.ts';

/**
 * Query provenance for a table returned by an in-memory execution. It exposes
 * the statement's text, which the statement holds, and its bound form, which
 * each read of {@link bound} binds and nothing keeps.
 */
export class InMemoryQueryProvenance {
  readonly #driver: Pick<DBDriver, 'bind'>;
  readonly #statement: EnginePlan;
  readonly #values: readonly unknown[];

  constructor(driver: Pick<DBDriver, 'bind'>, statement: EnginePlan, values: readonly unknown[]) {
    this.#driver = driver;
    this.#statement = statement;
    this.#values = values;
  }

  /** The statement with a placeholder for each value it reads. */
  get text(): string {
    return this.#statement.text().sql;
  }

  /** The SQL that the database would run for the execution. */
  get executed(): string {
    return this.bound().executable.sql;
  }

  /** Both texts, for a reader that writes the table's source as JSON (`tableToIPCBytes`). */
  toJSON(): { text: string; executed: string } {
    return { text: this.text, executed: this.executed };
  }

  /** Both forms of the statement with the values of the execution (`DBDriver.bind`), bound on each read. */
  bound(): ReturnType<DBDriver['bind']> {
    const text = this.#statement.text();
    return this.#driver.bind({
      sql: text.sql,
      parameters: textParameters(text, this.#values),
      placeholders: text.placeholders,
    });
  }
}
