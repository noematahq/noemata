import type { KeptStatement } from '@noemata/sql/kept_statement.ts';

/**
 * A hold of a kept statement for one execution (`PreparedStatement.open`):
 * the statement counts as open on its interning table and on every table
 * whose kept fragments it references until the hold is disposed, so a
 * release frees no chunk that the execution reads.
 */
export class KeptStatementHold implements Disposable {
  readonly #kept: KeptStatement;
  readonly #token: number;
  readonly #references: Disposable;

  constructor(kept: KeptStatement) {
    this.#kept = kept;
    this.#token = kept.table.openStatement();
    this.#references = kept.reopen();
  }

  [Symbol.dispose](): void {
    this.#references[Symbol.dispose]();
    this.#kept.table.closeStatement(this.#token);
  }
}
