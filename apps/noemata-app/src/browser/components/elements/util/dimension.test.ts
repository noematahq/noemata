import { describe, expect, it } from 'vitest';
import { dimensionStyles } from './dimension.ts';

describe('dimensionStyles', () => {
  it('turns a column or row count into a length of 4px steps', () => {
    expect(dimensionStyles('60c', '24r')).toEqual({
      width: 'calc(var(--chakra-spacing-1) * 60)',
      height: 'calc(var(--chakra-spacing-1) * 24)',
    });
  });

  it('lets `fill` grow along the main axis and `auto` leave the size alone', () => {
    expect(dimensionStyles('fill', 'auto')).toEqual({ flex: '1', minWidth: 0 });
    expect(dimensionStyles(undefined, 'fill')).toEqual({ flex: '1', minHeight: 0 });
  });
});
