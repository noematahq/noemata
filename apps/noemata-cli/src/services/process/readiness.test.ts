import { describe, expect, it } from 'vitest';
import { createReadyDetector, waitForReadyProbe, READY_SENTINEL } from './readiness.ts';

describe('waitForReadyProbe', () => {
  it('resolves true as soon as the probe succeeds', async () => {
    let calls = 0;
    const ok = await waitForReadyProbe(async () => ++calls >= 2, 5_000);
    expect(ok).toBe(true);
    expect(calls).toBe(2);
  });

  it('aborts promptly when the signal fires, instead of polling to the timeout', async () => {
    const ac = new AbortController();
    // A probe that never succeeds with a 60s timeout — without abort this
    // would hang for a minute. Abort shortly after starting and confirm it
    // returns `false` quickly (well under the timeout).
    setTimeout(() => ac.abort(), 30);
    const startedAt = Date.now();
    const ok = await waitForReadyProbe(async () => false, 60_000, ac.signal);
    const elapsed = Date.now() - startedAt;

    expect(ok).toBe(false);
    expect(elapsed).toBeLessThan(5_000);
  });

  it('returns false immediately when the signal is already aborted', async () => {
    const ok = await waitForReadyProbe(async () => true, 60_000, AbortSignal.abort());
    expect(ok).toBe(false);
  });
});

describe('createReadyDetector', () => {
  it('matches the sentinel as a full line, across chunk boundaries', () => {
    const detect = createReadyDetector();
    expect(detect('starting up\n')).toBe(false);
    expect(detect(`${READY_SENTINEL.slice(0, 4)}`)).toBe(false);
    expect(detect(`${READY_SENTINEL.slice(4)}\n`)).toBe(true);
    // Idempotent once matched.
    expect(detect('more output\n')).toBe(true);
  });
});
