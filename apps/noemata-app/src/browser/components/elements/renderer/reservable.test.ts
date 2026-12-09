import { describe, expect, it } from 'vitest';
import { isReservable } from './reservable.ts';

describe('isReservable', () => {
  it('reserves the grid container', () => {
    expect(isReservable('@element/grid')).toBe(true);
  });

  it('never reserves height-filling leaves (they fill their container instead)', () => {
    for (const type of [
      '@element/table',
      '@element/plot',
      '@element/treemap',
      '@element/arc',
      '@element/graph',
      '@element/waterfall',
    ]) {
      expect(isReservable(type)).toBe(false);
    }
  });
});
