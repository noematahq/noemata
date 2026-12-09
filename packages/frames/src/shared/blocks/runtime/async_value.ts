/** Discriminated union representing the state of an asynchronous value. */
export type AsyncValue<T> =
  { state: 'resolved'; value: T } | { state: 'rejected'; error: unknown } | { state: 'pending' };

/** Each member of a tuple as its own {@link AsyncValue}. */
export type AsyncValues<T extends unknown[]> = { [K in keyof T]: AsyncValue<T[K]> };

export function resolved<T>(value: T): AsyncValue<T> {
  return { state: 'resolved', value };
}

export function rejected<T = never>(error: unknown): AsyncValue<T> {
  return { state: 'rejected', error };
}

/**
 * The pending variant carries no payload, so one frozen instance serves every
 * caller. `useState(pending())` and friends evaluate this on every cycle even
 * when the result is discarded, and two pendings comparing equal is what a
 * change check should conclude anyway.
 */
const PENDING: AsyncValue<never> = Object.freeze({ state: 'pending' as const });

export function pending<T = never>(): AsyncValue<T> {
  return PENDING;
}

export function isResolved<T>(av: AsyncValue<T>): av is { state: 'resolved'; value: T } {
  return av.state === 'resolved';
}
