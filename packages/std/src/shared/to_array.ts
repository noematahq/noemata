import { isIterable } from './is_iterable.ts';

type ToArray<T> = T extends any[]
  ? T
  : T extends Iterable<infer U>
    ? U[]
    : T extends null
      ? never[]
      : T extends undefined
        ? never[]
        : T[];

export function toArray<T = unknown>(obj: T): ToArray<T>;
export function toArray(obj: unknown): any[] {
  if (obj === null || obj === undefined) {
    return [];
  }
  if (Array.isArray(obj) || isIterable(obj)) {
    return Array.from(obj);
  }
  return [obj];
}
