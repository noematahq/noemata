import { describe, expect, test } from 'vitest';
import { parseWindow } from './parse_window.ts';

describe('parseWindow', () => {
  test("is undefined without a window, so the page's own timerange applies", () => {
    expect(parseWindow(undefined)).toBeUndefined();
  });

  test('wraps a duration into a now-relative range', () => {
    expect(parseWindow('15m')).toEqual({ from: 'now-15m', to: 'now' });
  });
});
