import { describe, expect, it } from 'vitest';
import { edgeRule, outlineRule, overlayRule } from './rule.ts';

describe('edgeRule', () => {
  it('draws each edge as an inset shadow that takes no room', () => {
    expect(edgeRule('bottom', 'border')).toEqual({ boxShadow: 'inset 0 -1px 0 0 {colors.border}' });
    expect(edgeRule(['start', 'end', 'top'], 'fg', { width: 2 })).toEqual({
      boxShadow:
        'inset 2px 0 0 0 {colors.fg}, inset -2px 0 0 0 {colors.fg}, inset 0 2px 0 0 {colors.fg}',
    });
  });

  it('keeps a shadow the box already had', () => {
    expect(edgeRule('bottom', 'border', { also: '{shadows.lg}' }).boxShadow).toBe(
      'inset 0 -1px 0 0 {colors.border}, {shadows.lg}',
    );
  });
});

describe('outlineRule', () => {
  it('draws an inside outline', () => {
    expect(outlineRule('border.error', { width: 2, style: 'dashed' })).toEqual({
      outlineWidth: '2px',
      outlineStyle: 'dashed',
      outlineColor: 'border.error',
      outlineOffset: '-2px',
    });
  });
});

describe('overlayRule', () => {
  it('draws the rule on a layer above the content', () => {
    expect(overlayRule(edgeRule('bottom', 'border'))).toEqual({
      position: 'relative',
      _after: {
        content: '""',
        position: 'absolute',
        inset: '0',
        pointerEvents: 'none',
        zIndex: 1,
        boxShadow: 'inset 0 -1px 0 0 {colors.border}',
      },
    });
  });
});
