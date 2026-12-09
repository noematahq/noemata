/**
 * Runs `ask` until it returns an answer. `ask` returns `null` to be asked
 * again, e.g. when the user goes back from a follow-up prompt.
 */
export async function askUntilAnswered<T>(ask: () => Promise<T | null>): Promise<T> {
  for (;;) {
    const answer = await ask();
    if (answer !== null) {
      return answer;
    }
  }
}
