import * as clack from '@clack/prompts';
import {
  NO_ADOPTIONS,
  type AdoptionApproval,
} from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import { TableAdoptionRequiredError } from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import { adoptionQuestion } from '@noemata/deployment/publication/adoption_question.ts';
import { answerOrExit } from '../util/answer_or_exit.ts';

/** Asks whether `refusal.deployment` may adopt the tables of `refusal`. */
type ConfirmAdoption = (refusal: TableAdoptionRequiredError) => Promise<boolean>;

/**
 * Approves the existing tables without an owner comment that a publication
 * adopts. `--adopt-tables` approves every table. Otherwise the approval
 * grows by the tables the user confirms, and holds for every later attempt.
 */
export class AdoptionPolicy {
  private current: AdoptionApproval;
  private readonly confirm: ConfirmAdoption | null;

  /**
   * @param confirm Asks about refused tables; `null` where no prompt may run,
   *   as with `--yes` or without a terminal.
   */
  constructor(adoptTables: boolean, confirm: ConfirmAdoption | null) {
    this.current = adoptTables ? { all: {} } : NO_ADOPTIONS;
    this.confirm = confirm;
  }

  get approval(): AdoptionApproval {
    return this.current;
  }

  /**
   * Runs `attempt` with the current approval. When it throws
   * {@link TableAdoptionRequiredError}, asks about the refused tables and runs
   * `attempt` again with them approved. Throws the refusal when the policy
   * can't ask or the user declines.
   */
  async run<T>(attempt: (approval: AdoptionApproval) => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await attempt(this.current);
      } catch (error) {
        if (
          !TableAdoptionRequiredError.is(error) ||
          this.confirm === null ||
          'all' in this.current ||
          !(await this.confirm(error))
        ) {
          throw error;
        }
        this.current = { tables: new Set([...this.current.tables, ...error.tables]) };
      }
    }
  }
}

/** Asks in the terminal whether to adopt the tables of `refusal`, after the plan lists them. */
export async function confirmAdoption(refusal: TableAdoptionRequiredError): Promise<boolean> {
  return answerOrExit(
    await clack.confirm({
      message: adoptionQuestion(refusal.deployment, refusal.tables),
      initialValue: false,
    }),
  );
}
