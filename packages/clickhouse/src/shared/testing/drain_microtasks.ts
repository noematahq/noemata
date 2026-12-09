/**
 * Let every already-resolved continuation run before asserting.
 *
 * For tests that drive a queue or cache by hand: the work under test settles
 * across several `await` hops with no timer to wait on, so a fixed number of
 * microtask turns is what lets an assertion see the settled state.
 */
export async function drainMicrotasks(turns = 12): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}
