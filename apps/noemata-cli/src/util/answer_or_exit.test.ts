import { describe, expect, it, vi } from 'vitest';
import type * as ClackPrompts from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';

/**
 * Stands in for clack's cancel marker, which is a module-private
 * `Symbol('clack:cancel')` — unregistered, so a test cannot construct the real
 * one. `isCancel` is mocked to recognize this instead.
 */
const CANCELLED = Symbol('cancelled');

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClackPrompts>()),
  isCancel: (value: unknown) => value === CANCELLED,
}));

const { answerOrExit, CANCELLED_EXIT_CODE } = await import('./answer_or_exit.ts');

/** The code {@link answerOrExit} exits with for `response`, or `null` if it returned. */
function exitCodeFor(response: unknown, override?: number): number | null {
  try {
    answerOrExit(response, override);
    return null;
  } catch (error) {
    if (!GracefulExitError.is(error)) {
      throw error;
    }
    return error.exitCode;
  }
}

describe('answerOrExit', () => {
  it('returns a real answer untouched', () => {
    expect(answerOrExit('binary')).toBe('binary');
    expect(answerOrExit(false)).toBe(false);
  });

  /**
   * A cancelled prompt means the command did not do what it was asked, so it
   * must not report success: `noemata compose up && open …` would otherwise open a
   * browser at a stack that was never started. 130 is `128 + SIGINT`, matching
   * what a signalled shutdown of a running stack reports — the same keystroke
   * reads the same either side of setup.
   */
  it('exits 130 when the user cancels', () => {
    expect(exitCodeFor(CANCELLED)).toBe(130);
    expect(CANCELLED_EXIT_CODE).toBe(130);
  });

  it('honours an explicit code for prompts where cancelling is a success', () => {
    expect(exitCodeFor(CANCELLED, 0)).toBe(0);
  });
});
