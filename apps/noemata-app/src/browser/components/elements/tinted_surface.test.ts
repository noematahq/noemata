import { describe, expect, it } from 'vitest';
import { resolveTintedSurface, surfaceStyles } from './tinted_surface.ts';

describe('resolveTintedSurface', () => {
  it('maps each background color to a palette and fill', () => {
    const colors = ['default', 'muted', 'inverted', 'error', 'warning', 'success', 'info'] as const;
    expect(Object.fromEntries(colors.map((color) => [color, resolveTintedSurface(color)]))).toEqual(
      {
        default: null,
        muted: { colorPalette: 'gray', fill: 'subtle' },
        inverted: { colorPalette: 'gray', fill: 'solid' },
        error: { colorPalette: 'red', fill: 'subtle' },
        warning: { colorPalette: 'orange', fill: 'subtle' },
        success: { colorPalette: 'green', fill: 'subtle' },
        info: { colorPalette: 'blue', fill: 'subtle' },
      },
    );
  });
});

describe('surfaceStyles', () => {
  it('fills a tinted surface and draws the border from the accent color', () => {
    expect(surfaceStyles(resolveTintedSurface('error'), { border: true })).toEqual({
      colorPalette: 'red',
      bg: 'colorPalette.subtle',
      color: 'colorPalette.fg',
      '--surface-accent': 'var(--chakra-colors-color-palette-muted)',
      boxShadow: 'inset 0 0 0 1px var(--surface-accent)',
    });
  });

  it('lets an authored text color replace the surface text color', () => {
    expect(surfaceStyles(resolveTintedSurface('inverted'), { color: 'muted' })).toMatchObject({
      bg: 'colorPalette.solid',
      color: 'fg.muted',
    });
  });

  it('draws no border and no fill without a tint', () => {
    expect(surfaceStyles(resolveTintedSurface('default'), { border: true })).toEqual({});
  });
});
