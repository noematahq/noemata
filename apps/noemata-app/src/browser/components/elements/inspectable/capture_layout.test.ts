import { describe, expect, it } from 'vitest';
import { layoutCaptures } from './capture_layout.ts';

describe('layoutCaptures', () => {
  it('places a single block at the origin', () => {
    expect(layoutCaptures([{ x: 240, y: 900, width: 300, height: 200 }], 16)).toEqual({
      positions: [{ x: 0, y: 0 }],
      width: 300,
      height: 200,
    });
  });

  it('reads the fields of a DOMRect', () => {
    class Rect {
      get x() {
        return 100;
      }
      get y() {
        return 50;
      }
      get width() {
        return 300;
      }
      get height() {
        return 200;
      }
    }
    expect(layoutCaptures([new Rect()], 16)).toEqual({
      positions: [{ x: 0, y: 0 }],
      width: 300,
      height: 200,
    });
  });

  it('keeps neighbouring blocks in their relative positions', () => {
    expect(
      layoutCaptures(
        [
          { x: 100, y: 50, width: 300, height: 200 },
          { x: 408, y: 50, width: 300, height: 200 },
        ],
        16,
      ),
    ).toEqual({
      positions: [
        { x: 0, y: 0 },
        { x: 308, y: 0 },
      ],
      width: 608,
      height: 200,
    });
  });

  it('reduces the empty space between distant blocks to the gap', () => {
    expect(
      layoutCaptures(
        [
          { x: 0, y: 2000, width: 300, height: 100 },
          { x: 0, y: 0, width: 600, height: 200 },
        ],
        16,
      ),
    ).toEqual({
      positions: [
        { x: 0, y: 216 },
        { x: 0, y: 0 },
      ],
      width: 600,
      height: 316,
    });
  });

  it('keeps a block that spans two others below them', () => {
    expect(
      layoutCaptures(
        [
          { x: 0, y: 0, width: 100, height: 100 },
          { x: 500, y: 0, width: 100, height: 100 },
          { x: 0, y: 400, width: 600, height: 100 },
        ],
        16,
      ),
    ).toEqual({
      positions: [
        { x: 0, y: 0 },
        { x: 116, y: 0 },
        { x: 0, y: 116 },
      ],
      width: 600,
      height: 216,
    });
  });

  it('places blocks from different rows and columns side by side', () => {
    // A block at the top right and a block at the bottom left of a page.
    expect(
      layoutCaptures(
        [
          { x: 1190, y: 0, width: 567, height: 437 },
          { x: 0, y: 465, width: 1160, height: 670 },
        ],
        16,
      ),
    ).toEqual({
      positions: [
        { x: 1176, y: 0 },
        { x: 0, y: 0 },
      ],
      width: 1743,
      height: 670,
    });
  });

  it('keeps a block below the block that separates it from the top', () => {
    expect(
      layoutCaptures(
        [
          { x: 0, y: 0, width: 300, height: 100 },
          { x: 0, y: 200, width: 300, height: 100 },
          { x: 400, y: 200, width: 300, height: 100 },
        ],
        16,
      ),
    ).toEqual({
      positions: [
        { x: 0, y: 0 },
        { x: 0, y: 116 },
        { x: 316, y: 0 },
      ],
      width: 616,
      height: 216,
    });
  });
});
