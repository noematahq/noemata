import { describe, expect, it } from 'vitest';
import { shadeColor } from './shade_color.ts';

describe('shadeColor', () => {
  it('returns the input unchanged when amount is zero', () => {
    expect(shadeColor('#3366cc', 0)).toBe('#3366cc');
  });

  it('mixes toward white for a positive amount', () => {
    // halfway to white: each channel moves 50% toward 255
    expect(shadeColor('#000000', 0.5)).toBe('#808080');
  });

  it('mixes toward black for a negative amount', () => {
    expect(shadeColor('#ffffff', -0.5)).toBe('#808080');
  });

  it('expands 3-digit hex before shading', () => {
    expect(shadeColor('#fff', -1)).toBe('#000000');
  });

  it('shades rgb() colors', () => {
    expect(shadeColor('rgb(0, 0, 0)', 1)).toBe('#ffffff');
  });

  it('returns the input unchanged when it cannot be parsed', () => {
    expect(shadeColor('not-a-color', 0.5)).toBe('not-a-color');
  });
});
