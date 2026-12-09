import { describe, expect, it } from 'vitest';
import { buildBlockPrefill, timerangeSnapshot } from './notebook_block_prefill.ts';

describe('timerangeSnapshot', () => {
  it('resolves a view window to an absolute ISO snapshot', () => {
    expect(
      timerangeSnapshot({ from: '2026-06-22T14:00:00.000Z', to: '2026-06-22T15:00:00.000Z' }),
    ).toEqual({ from: '2026-06-22T14:00:00.000Z', to: '2026-06-22T15:00:00.000Z' });
  });

  it('falls back to the last 15 minutes when there is no window', () => {
    const snapshot = timerangeSnapshot(null);
    const span = Date.parse(snapshot.to) - Date.parse(snapshot.from);
    expect(span).toBe(15 * 60_000);
  });

  it('resolves epoch-ms bounds rather than falling back', () => {
    // The view reports `from` / `to` as the raw URL strings, so a link written
    // in the epoch-ms convention arrives here unparsed.
    expect(timerangeSnapshot({ from: '1781200800000', to: '1781204400000' })).toEqual({
      from: '2026-06-11T18:00:00.000Z',
      to: '2026-06-11T19:00:00.000Z',
    });
  });
});

describe('buildBlockPrefill', () => {
  it('snapshots the frame and window as fence metadata over an empty body', () => {
    expect(
      buildBlockPrefill({
        frameId: 'services/checkout',
        timerange: { from: '2026-06-22T14:00:00.000Z', to: '2026-06-22T15:00:00.000Z' },
      }),
    ).toEqual({
      source: '{}',
      frame: 'services/checkout',
      from: '2026-06-22T14:00:00.000Z',
      to: '2026-06-22T15:00:00.000Z',
    });
  });

  it('omits the frame when only a window is in view', () => {
    expect(
      buildBlockPrefill({
        frameId: null,
        timerange: { from: '2026-06-22T14:00:00.000Z', to: '2026-06-22T15:00:00.000Z' },
      }),
    ).toEqual({ source: '{}', from: '2026-06-22T14:00:00.000Z', to: '2026-06-22T15:00:00.000Z' });
  });

  it('is just an empty body when nothing is in view', () => {
    expect(buildBlockPrefill({ frameId: null, timerange: null })).toEqual({ source: '{}' });
  });
});
