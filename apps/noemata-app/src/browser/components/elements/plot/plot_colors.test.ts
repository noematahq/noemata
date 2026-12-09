import { describe, expect, it } from 'vitest';
import { shadedRange, translucent, type BaseColors } from './plot_colors.ts';

/** A palette smaller than the series count, so colours cycle (collisions). */
const BASE: BaseColors = {
  domain: ['a', 'b', 'c', 'd'],
  range: ['#red', '#green'], // a,c → #red; b,d → #green
};

describe('shadedRange', () => {
  it('returns one colour per series, cycling the palette, when nothing is hovered', () => {
    expect(shadedRange(BASE, null)).toEqual(['#red', '#green', '#red', '#green']);
  });

  it('keeps only the hovered series solid; its colour twin fades independently', () => {
    // 'a' and 'c' share #red; hovering 'a' must NOT keep 'c' solid.
    expect(shadedRange(BASE, 'a')).toEqual([
      '#red',
      translucent('#green'),
      translucent('#red'),
      translucent('#green'),
    ]);
  });

  it('can highlight a series past the palette length (a cycled slot)', () => {
    // 'c' is index 2, beyond the 2-colour palette — it must still be addressable.
    expect(shadedRange(BASE, 'c')).toEqual([
      translucent('#red'),
      translucent('#green'),
      '#red',
      translucent('#green'),
    ]);
  });
});
