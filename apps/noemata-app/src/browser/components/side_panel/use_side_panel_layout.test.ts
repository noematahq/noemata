import { describe, expect, it } from 'vitest';
import { evenSplitShare, MIN_PANEL_SHARE } from './use_side_panel_layout.ts';

describe('evenSplitShare', () => {
  it('keeps an even split even when growing the container', () => {
    // 30% container split 50/50 (15/15); grow to 36% → +3 each → 18/18, still 0.5.
    expect(evenSplitShare(30, 0.5, 36)).toBeCloseTo(0.5);
  });

  it('moves both edges by the same amount, drifting the share toward even', () => {
    // 30% container, left column 0.6 (18/12); grow to 36% → +3 each → 21/15.
    expect(evenSplitShare(30, 0.6, 36)).toBeCloseTo(21 / 36);
  });

  it('distributes a shrink evenly too', () => {
    // 30% container, left column 0.6 (18/12); shrink to 24% → -3 each → 15/9.
    expect(evenSplitShare(30, 0.6, 24)).toBeCloseTo(15 / 24);
  });

  it('never starves a panel below the minimum share', () => {
    // A large shrink that would push the right column under the floor is clamped.
    expect(evenSplitShare(30, 0.7, 20)).toBe(1 - MIN_PANEL_SHARE);
  });
});
