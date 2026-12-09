import { describe, expect, it } from 'vitest';
import { getDrawerCascadeLayout } from './drawer_layout.ts';

/** `[width per slot] → layout of every slot`, as it renders in the cascade. */
function serializeCascade(widths: string[]) {
  return Object.fromEntries(
    widths.map((width, depth) => {
      const { rightOffset, cascadeWidth, isTopmost } = getDrawerCascadeLayout(widths, depth, width);
      return [`depth ${depth}`, { rightOffset, cascadeWidth, isTopmost }];
    }),
  );
}

describe('getDrawerCascadeLayout', () => {
  it('sits the only drawer flush against the cascade edge', () => {
    expect(serializeCascade(['28rem'])).toEqual({
      'depth 0': { rightOffset: '0px', cascadeWidth: 'calc(28rem)', isTopmost: true },
    });
  });

  it('offsets each drawer by the widths stacked on top of it', () => {
    expect(serializeCascade(['24rem', '24rem', '24rem'])).toEqual({
      'depth 0': {
        rightOffset: 'calc(24rem + 24rem)',
        cascadeWidth: 'calc(24rem + 24rem + 24rem)',
        isTopmost: false,
      },
      'depth 1': {
        rightOffset: 'calc(24rem)',
        cascadeWidth: 'calc(24rem + 24rem + 24rem)',
        isTopmost: false,
      },
      'depth 2': {
        rightOffset: '0px',
        cascadeWidth: 'calc(24rem + 24rem + 24rem)',
        isTopmost: true,
      },
    });
  });

  it('offsets by actual widths when the drawers are sized differently', () => {
    // A uniform-width cascade would put depth 0 at `2 * 32rem`, overlapping the
    // 20rem drawer on top of it and leaving a gap beside the 40rem one.
    expect(serializeCascade(['32rem', '40rem', '20rem'])).toEqual({
      'depth 0': {
        rightOffset: 'calc(40rem + 20rem)',
        cascadeWidth: 'calc(32rem + 40rem + 20rem)',
        isTopmost: false,
      },
      'depth 1': {
        rightOffset: 'calc(20rem)',
        cascadeWidth: 'calc(32rem + 40rem + 20rem)',
        isTopmost: false,
      },
      'depth 2': {
        rightOffset: '0px',
        cascadeWidth: 'calc(32rem + 40rem + 20rem)',
        isTopmost: true,
      },
    });
  });

  it('sizes the cascade from its own width before the drawer has registered', () => {
    expect(getDrawerCascadeLayout([], 0, '48rem')).toEqual({
      rightOffset: '0px',
      cascadeWidth: 'calc(48rem)',
      // The parent still owns Escape until this drawer's registration lands.
      isTopmost: false,
    });
  });

  it('leaves a not-yet-registered child at the edge, below its registered parent', () => {
    expect(getDrawerCascadeLayout(['32rem'], 1, '20rem')).toEqual({
      rightOffset: '0px',
      cascadeWidth: 'calc(32rem + 20rem)',
      isTopmost: false,
    });
  });
});
