import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { config as rxjsConfig } from 'rxjs';
import { captureUnhandledErrors } from './unhandled_error_capture.ts';

describe('captureUnhandledErrors', () => {
  let previous: typeof rxjsConfig.onUnhandledError;
  const original: unknown[] = [];

  beforeEach(() => {
    previous = rxjsConfig.onUnhandledError;
    original.length = 0;
    rxjsConfig.onUnhandledError = (error) => original.push(error);
  });

  afterEach(() => {
    rxjsConfig.onUnhandledError = previous;
  });

  const raise = (error: unknown): void => rxjsConfig.onUnhandledError!(error);

  test('releases in any order restore the original handler', () => {
    const installed = rxjsConfig.onUnhandledError;
    const releaseFirst = captureUnhandledErrors(() => {});
    const releaseSecond = captureUnhandledErrors(() => {});
    releaseFirst();
    releaseSecond();

    expect(rxjsConfig.onUnhandledError).toBe(installed);
    expect(process.listeners('unhandledRejection')).not.toContain(installed);
  });

  test('a handler installed over the dispatcher reaches the original handler after release', () => {
    const captured: unknown[] = [];
    const release = captureUnhandledErrors((error) => captured.push(error));
    const dispatcher = rxjsConfig.onUnhandledError!;
    const wrapped: unknown[] = [];
    rxjsConfig.onUnhandledError = (error) => {
      wrapped.push(error);
      dispatcher(error);
    };
    raise('during');
    release();
    raise('after');
    // A second capture keeps the wrapping handler in place and does not loop.
    const captureAgain: unknown[] = [];
    const releaseAgain = captureUnhandledErrors((error) => captureAgain.push(error));
    raise('again');
    releaseAgain();

    expect({ captured, wrapped, original, captureAgain }).toEqual({
      captured: ['during'],
      wrapped: ['during', 'after', 'again'],
      original: ['after'],
      captureAgain: ['again'],
    });
  });

  test('an unhandled rejection reaches every open capture', () => {
    const first: unknown[] = [];
    const second: unknown[] = [];
    const releaseFirst = captureUnhandledErrors((error) => first.push(error));
    const releaseSecond = captureUnhandledErrors((error) => second.push(error));
    process.emit('unhandledRejection', 'rejected', Promise.resolve());
    releaseFirst();
    releaseSecond();

    expect({ first, second }).toEqual({ first: ['rejected'], second: ['rejected'] });
  });
});
