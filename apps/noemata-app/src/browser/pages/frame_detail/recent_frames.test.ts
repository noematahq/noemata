import { describe, expect, it } from 'vitest';
import { MAX_RECENT_FRAMES, type RecentFrame, addRecentFrame } from './recent_frames.ts';

function entry(frameId: string, openedAt: number, title = frameId): RecentFrame {
  return { frameId, title, openedAt };
}

describe('addRecentFrame', () => {
  it('prepends a new instance as the most recent', () => {
    const next = addRecentFrame([entry('a', 1)], entry('b', 2));
    expect(next.map((item) => item.frameId)).toEqual(['b', 'a']);
  });

  it('moves a re-opened instance to the front, refreshing title and timestamp', () => {
    const current = [entry('a', 1, 'A v1'), entry('b', 2)];
    const next = addRecentFrame(current, entry('a', 3, 'A v2'));
    expect(next).toEqual([entry('a', 3, 'A v2'), entry('b', 2)]);
  });

  it('caps the list at the maximum, dropping the oldest', () => {
    // Seed is most-recent-first, so the last entry (`f7`) is the oldest.
    const seed = Array.from({ length: MAX_RECENT_FRAMES }, (_, i) => entry(`f${i}`, i));
    const next = addRecentFrame(seed, entry('newest', 99));
    expect(next).toHaveLength(MAX_RECENT_FRAMES);
    expect(next[0]).toEqual(entry('newest', 99));
    expect(next.map((item) => item.frameId)).not.toContain(`f${MAX_RECENT_FRAMES - 1}`);
  });

  it('does not mutate the input list', () => {
    const current = [entry('a', 1)];
    addRecentFrame(current, entry('b', 2));
    expect(current).toEqual([entry('a', 1)]);
  });
});
