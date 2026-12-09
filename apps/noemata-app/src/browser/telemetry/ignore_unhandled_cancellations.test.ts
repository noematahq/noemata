import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { config as rxjsConfig } from 'rxjs';
import { abortError } from '@noemata/std/abort.ts';
import { ignoreUnhandledCancellations } from './ignore_unhandled_cancellations.ts';

/** What `@clickhouse/client-web` rejects a request whose signal fired with. */
function driverAbortError(): Error {
  return new Error('The user aborted a request.');
}

/**
 * A stand-in for zone.js: records what the patch lets through to the reporter
 * it wrapped, without loading zone.js itself (which patches `Promise` and every
 * timer for the whole worker).
 */
function fakeZone() {
  const reported: unknown[] = [];
  const api = { onUnhandledError: (error: unknown) => reported.push(error) };
  const zone = {
    __load_patch(_name: string, patch: (g: unknown, z: unknown, a: typeof api) => void) {
      patch(globalThis, zone, api);
    },
  };
  return { zone, api, reported };
}

describe('ignoreUnhandledCancellations', () => {
  let previousZone: unknown;
  let previousRxjs: typeof rxjsConfig.onUnhandledError;

  beforeEach(() => {
    previousZone = (globalThis as { Zone?: unknown }).Zone;
    previousRxjs = rxjsConfig.onUnhandledError;
  });

  afterEach(() => {
    (globalThis as { Zone?: unknown }).Zone = previousZone;
    rxjsConfig.onUnhandledError = previousRxjs;
  });

  test('drops cancellations from zone.js and reports everything else', () => {
    const { zone, api, reported } = fakeZone();
    (globalThis as { Zone?: unknown }).Zone = zone;

    ignoreUnhandledCancellations();

    const failure = new Error('Code: 47. Unknown expression identifier');
    api.onUnhandledError(driverAbortError());
    api.onUnhandledError(abortError());
    api.onUnhandledError(new Error('query failed', { cause: abortError() }));
    api.onUnhandledError(failure);

    expect(reported).toEqual([failure]);
  });

  test('drops a cancellation zone.js wrapped rather than rethrew', () => {
    const { zone, api, reported } = fakeZone();
    (globalThis as { Zone?: unknown }).Zone = zone;

    ignoreUnhandledCancellations();

    api.onUnhandledError(
      Object.assign(new Error('Uncaught (in promise)'), { rejection: driverAbortError() }),
    );

    expect(reported).toEqual([]);
  });

  test('drops cancellations from rxjs and rethrows everything else', () => {
    rxjsConfig.onUnhandledError = null;
    (globalThis as { Zone?: unknown }).Zone = undefined;

    ignoreUnhandledCancellations();

    const report = rxjsConfig.onUnhandledError!;
    expect(() => report(driverAbortError())).not.toThrow();
    expect(() => report(abortError())).not.toThrow();

    const failure = new Error('query failed');
    expect(() => report(failure)).toThrow(failure);
  });

  test('keeps an rxjs handler that was already configured', () => {
    const seen: unknown[] = [];
    rxjsConfig.onUnhandledError = (error) => seen.push(error);
    (globalThis as { Zone?: unknown }).Zone = undefined;

    ignoreUnhandledCancellations();

    const failure = new Error('query failed');
    rxjsConfig.onUnhandledError!(driverAbortError());
    rxjsConfig.onUnhandledError!(failure);

    expect(seen).toEqual([failure]);
  });
});
