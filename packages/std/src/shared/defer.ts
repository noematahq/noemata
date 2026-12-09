type DeferredResolve<T> = T extends void ? () => void : (value: T) => void;

interface Deferred<T = unknown> {
  resolve: DeferredResolve<T>;
  reject(err: Error): void;
  asPromise(): Promise<T>;
}

export function defer<T = unknown>(): Deferred<T> {
  let resolve: DeferredResolve<T>;
  let reject: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res as DeferredResolve<T>;
    reject = rej;
  });

  return {
    resolve: resolve!,
    reject: reject!,
    asPromise: () => promise,
  };
}
