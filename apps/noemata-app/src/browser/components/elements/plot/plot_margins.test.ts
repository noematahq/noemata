import { describe, expect, test } from 'vitest';
import type { AxisSides } from './axis_margins.ts';
import { verticalMargins } from './plot_margins.ts';

const NO_AXES: AxisSides = {
  yOnLeft: false,
  yOnRight: false,
  xAtTop: false,
  xAtBottom: false,
  fxAtTop: false,
  fxAtBottom: false,
  fyOnLeft: false,
  fyOnRight: false,
};

describe('verticalMargins', () => {
  test('a compact plot keeps only room for its stroke', () => {
    expect(verticalMargins(true, { ...NO_AXES, yOnLeft: true, xAtBottom: true })).toEqual({
      top: 1,
      bottom: 1,
    });
  });

  test('a plot with both axes reserves the vertical axis top and the horizontal axis bottom', () => {
    expect(verticalMargins(false, { ...NO_AXES, yOnLeft: true, xAtBottom: true })).toEqual({
      top: 20,
      bottom: 32,
    });
  });

  test('an axis on top takes the horizontal axis room there', () => {
    expect(verticalMargins(false, { ...NO_AXES, yOnLeft: true, xAtTop: true })).toEqual({
      top: 32,
      bottom: 16,
    });
    expect(verticalMargins(false, { ...NO_AXES, fxAtTop: true, xAtBottom: true })).toEqual({
      top: 32,
      bottom: 32,
    });
  });

  test('a vertical axis alone leaves room for the outermost tick label below', () => {
    expect(verticalMargins(false, { ...NO_AXES, fyOnRight: true })).toEqual({
      top: 20,
      bottom: 16,
    });
  });

  test('a plot without axes reserves nothing', () => {
    expect(verticalMargins(false, NO_AXES)).toEqual({ top: 0, bottom: 0 });
  });

  test('every margin of a plot with axes is a multiple of the 4px row unit', () => {
    const flags = [true, false];
    for (const yOnLeft of flags) {
      for (const fyOnRight of flags) {
        for (const xAtTop of flags) {
          for (const xAtBottom of flags) {
            const { top, bottom } = verticalMargins(false, {
              ...NO_AXES,
              yOnLeft,
              fyOnRight,
              xAtTop,
              xAtBottom,
            });
            expect([top % 4, bottom % 4]).toEqual([0, 0]);
          }
        }
      }
    }
  });
});
