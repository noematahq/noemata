import { getCurrentHooks } from './hooks_context.ts';

type StateSetterArgs<T, U extends T | undefined = T | undefined> = T | ((prev: U) => T);

export interface StateSetter<T, U extends T | undefined = T | undefined> {
  (next: StateSetterArgs<T, U>): void;
}

export type StateTuple<T, U extends T | undefined = T | undefined> = [U, StateSetter<T, U>];

interface StateHookState<T, U extends T | undefined = T | undefined> {
  value: T;
  setter: StateSetter<T, U>;
}

export function createStateSetter<T, U extends T | undefined = T | undefined>(
  getValue: () => U,
  setValue: (value: T) => void,
): StateSetter<T, U> {
  return (nextOrFn) => {
    const value =
      typeof nextOrFn === 'function' ? (nextOrFn as (prev: U) => T)(getValue()) : nextOrFn;

    setValue(value);
  };
}

/**
 * Returns a stateful value and a setter function. The setter stores the value
 * and invalidates the zone.
 *
 * Follows the same API as React's `useState`.
 */
export function useState<T>(initial: T): StateTuple<T, T>;
export function useState<T>(initial?: T): StateTuple<T, T | undefined>;
export function useState(initial?: unknown) {
  const hooks = getCurrentHooks();
  const slot = hooks.getHook<StateHookState<unknown>>('state');
  const zone = hooks.zone;

  if (!slot.state) {
    slot.state = {
      value: initial,
      setter: createStateSetter(
        () => slot.state!.value,
        (next) => {
          slot.state!.value = next;
          zone.invalidate();
        },
      ),
    };
  }

  return [slot.state.value, slot.state.setter];
}
