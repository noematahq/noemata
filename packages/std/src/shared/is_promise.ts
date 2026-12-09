export function isPromise(value: unknown): value is Promise<unknown>;
export function isPromise<T extends Promise<any>>(value: T): value is Extract<T, Promise<any>>;
export function isPromise<T>(value: T) {
  return !!value && typeof value === 'object' && 'then' in value;
}
