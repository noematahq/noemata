import * as clack from '@clack/prompts';

import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';

/**
 * Exit code for a prompt the user backed out of, with Ctrl-C or Escape.
 *
 * `128 + SIGINT`, the shell's own code for an interrupted program, and what
 * every service the CLI stops already reports for a signalled shutdown — so the
 * same keystroke reads the same whether it lands on a setup question or on a
 * running stack.
 *
 * Non-zero because it has to be: a cancelled prompt means the command did not
 * do what it was asked. `noemata compose up && open …` must not open a browser at a
 * stack that was never started, and `noemata rm` that was called off has not
 * removed anything. (Escape reports the same code, which is a small fiction —
 * the outcome is identical, and Ctrl-C is the gesture people use.)
 */
export const CANCELLED_EXIT_CODE = 130;

/**
 * Unwrap a `@clack/prompts` answer, exiting the process when the user cancelled
 * it rather than returning clack's cancel symbol into code that expects a
 * value.
 *
 * Pass {@link exitCode} only where cancelling genuinely means success — a
 * prompt that offers an *extra* action the command does not need.
 */
export function answerOrExit<T>(response: T | symbol, exitCode: number = CANCELLED_EXIT_CODE): T {
  if (clack.isCancel(response)) {
    throw new GracefulExitError(exitCode);
  }
  return response;
}
