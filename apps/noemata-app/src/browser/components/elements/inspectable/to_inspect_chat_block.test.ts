import { describe, expect, it } from 'vitest';
import { chatScreenshotDPR } from './to_inspect_chat_block.ts';

describe('chatScreenshotDPR', () => {
  it.each([
    { name: 'keeps the display scale for a block that fits', size: [824, 336], display: 2, dpr: 2 },
    { name: 'reduces the scale to fit the longest edge', size: [1280, 640], display: 2, dpr: 1.6 },
    {
      name: 'uses the height when it is the longest edge',
      size: [400, 1600],
      display: 2,
      dpr: 1.28,
    },
    { name: 'does not go below one device pixel', size: [4096, 600], display: 2, dpr: 1 },
    { name: 'does not exceed the display scale', size: [200, 100], display: 1, dpr: 1 },
  ])('$name', ({ size: [width, height], display, dpr }) => {
    expect(chatScreenshotDPR(width!, height!, display)).toBe(dpr);
  });
});
