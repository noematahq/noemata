import type { EmptyObject } from '@noemata/std-types/empty_object.ts';
import type { Keys } from '@noemata/std-types/keys.ts';

export type FromExternalVariant<T extends EmptyObject> = T extends any
  ? {
      [K in keyof T]: { type: K; value: T[K] };
    }[keyof T]
  : never;

export type ExtractVariant<T, U extends Keys<T>> = T extends T
  ? U extends keyof T
    ? T
    : never
  : never;

export function fromExternalVariant<T extends EmptyObject>(obj: T): FromExternalVariant<T> {
  const keys = Object.keys(obj);

  if (keys.length !== 1) {
    throw new Error(
      `Expected one (1) key in object, found: ${keys.length > 2 ? keys.length : keys.join(',')}`,
    );
  }

  const key = keys[0] as keyof T;

  return {
    type: key,
    value: obj[key],
  } as FromExternalVariant<T>;
}
