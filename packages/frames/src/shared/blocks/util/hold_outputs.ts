import { Subscription, type Observable, type PartialObserver } from 'rxjs';

/** Observes a stream only to keep it subscribed; its values and errors are ignored. */
const HOLD: PartialObserver<unknown> = { error: () => {} };

/**
 * Subscribes each of `outputs` so a shared stream keeps its source while its
 * consumers switch, and returns the subscription that releases them all.
 * Subscribe only streams that are already connected: holding an idle one
 * starts its work.
 */
export function holdOutputs(outputs: Iterable<Observable<unknown>>): Subscription {
  const held = new Subscription();
  for (const output of outputs) {
    held.add(output.subscribe(HOLD));
  }
  return held;
}
