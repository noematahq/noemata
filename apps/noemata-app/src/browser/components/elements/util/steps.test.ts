import { describe, expect, it } from 'vitest';
import { stepCount } from '@noemata/frames/shared/blocks/nodes/blocks/steps.ts';
import { rowsRemainder, stepsLength, wholeRowsHeight } from './steps.ts';

describe('steps', () => {
  it('turns a row or column count into a length of 4px steps', () => {
    expect(stepCount('24r')).toBe(24);
    expect(stepsLength(stepCount('60c'))).toBe('calc(var(--chakra-spacing-1) * 60)');
  });

  it('caps a scroll area at the header plus the whole rows that fit', () => {
    expect(wholeRowsHeight('100%', '48px', '36px')).toBe(
      'calc(36px + round(down, 100% - 36px, 48px))',
    );
    expect(wholeRowsHeight('100%', '28px')).toBe('calc(0px + round(down, 100% - 0px, 28px))');
  });

  it('names the height left over after the header and the whole rows', () => {
    expect(rowsRemainder('48px', '36px')).toBe(
      'calc(100% - 36px - round(down, 100% - 36px, 48px))',
    );
  });
});
