// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { categoricalColorValue } from '@noemata/frames/shared/blocks/runtime/categorical_palette.ts';
import { applyColorScale } from './apply_color_scale.ts';

describe('applyColorScale', () => {
  it('maps a categorical value to its zipped range colour', () => {
    // The seam the arc/hierarchy element relies on for a shared colour scale: an
    // explicit domain + range (from the coordinator) resolves each value to its
    // token colour by position, so a group reads the same colour as a sibling
    // plot drawing the same domain + range.
    const apply = applyColorScale({
      type: 'categorical',
      domain: ['fable', 'opus'],
      range: [categoricalColorValue(0), categoricalColorValue(1)],
    });

    expect(apply('fable')).toBe(categoricalColorValue(0));
    expect(apply('opus')).toBe(categoricalColorValue(1));
  });
});
