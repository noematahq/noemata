import { describe, expect, test } from 'vitest';
import { resolveRenderWindow } from './render_window.ts';

/** 2026-01-01T12:00:00Z, so every expectation reads as a round offset from it. */
const NOW = Date.UTC(2026, 0, 1, 12);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The resolved window as offsets from {@link NOW}, in minutes. */
const minutesFromNow = (window: { start: number; end: number }) => ({
  start: (window.start - NOW) / MINUTE,
  end: (window.end - NOW) / MINUTE,
});

describe('resolveRenderWindow', () => {
  test('falls back to the built-in window when nothing declares one', () => {
    const window = resolveRenderWindow({
      window: undefined,
      url: undefined,
      defaultTimerange: undefined,
      now: NOW,
    });

    expect(minutesFromNow(window)).toEqual({ start: -15, end: 0 });
  });

  test("takes the route's declared default_timerange", () => {
    const window = resolveRenderWindow({
      window: undefined,
      url: undefined,
      defaultTimerange: { from: { value: -7, unit: 'days' } },
      now: NOW,
    });

    expect(minutesFromNow(window)).toEqual({ start: -7 * 24 * 60, end: 0 });
  });

  test('the run window beats the declared default', () => {
    const window = resolveRenderWindow({
      window: { from: 'now-6h', to: 'now' },
      url: undefined,
      defaultTimerange: { from: { value: -7, unit: 'days' } },
      now: NOW,
    });

    expect(minutesFromNow(window)).toEqual({ start: -6 * 60, end: 0 });
  });

  test('URL state beats the run window, per bound', () => {
    // `seededUrlState` layers `url` over the window one key at a time, so a URL
    // carrying only `from` keeps the window's `to`.
    const window = resolveRenderWindow({
      window: { from: 'now-6h', to: 'now-1h' },
      url: { from: 'now-2h' },
      defaultTimerange: undefined,
      now: NOW,
    });

    expect(minutesFromNow(window)).toEqual({ start: -2 * 60, end: -60 });
  });

  test('a lone seeded bound leaves the declared default in charge', () => {
    // The timerange codec decodes nothing from a half-filled pair, so the
    // render reads at the route's own window — and the sample must too.
    const window = resolveRenderWindow({
      window: undefined,
      url: { from: 'now-2h' },
      defaultTimerange: { from: { value: -7, unit: 'days' } },
      now: NOW,
    });

    expect(minutesFromNow(window)).toEqual({ start: -7 * 24 * 60, end: 0 });
  });

  test('absolute bounds resolve to their own instants, whatever `now` is', () => {
    const window = resolveRenderWindow({
      window: undefined,
      url: { from: '2026-01-01T09:00:00Z', to: '2026-01-01T10:00:00Z' },
      defaultTimerange: undefined,
      now: NOW,
    });

    expect(window).toEqual({ start: NOW - 3 * HOUR, end: NOW - 2 * HOUR });
  });
});
