// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';
import { enclosesArea } from './encloses_area.ts';

/**
 * Stub geometry: happy-dom implements no SVG measurement, so a real glyph
 * reports zero length here and every shape reads as closed. These drive
 * `enclosesArea` with the measurements a browser produces (taken from the
 * glyphs themselves) rather than rendering one.
 */
function stubPath(start: [number, number], end: [number, number]): Element {
  const path = Object.create(SVGPathElement.prototype) as SVGPathElement;
  // `enclosesArea` reads only `x`/`y`, so the stub returns a point rather than
  // a full `DOMPoint`; the assignments are typed through the real signatures.
  const pointAt: SVGPathElement['getPointAtLength'] = ((at: number) => {
    const [x, y] = at === 0 ? start : end;
    return { x, y };
  }) as SVGPathElement['getPointAtLength'];
  Object.assign(path, { getTotalLength: () => 10, getPointAtLength: pointAt });
  return path;
}

describe('enclosesArea', () => {
  test('rejects a path whose ends do not meet', () => {
    // `LuBot`'s antenna (`M12 8V4H8`) — filling it closes the L into a triangle.
    expect(enclosesArea(stubPath([12, 8], [8, 4]))).toBe(false);
    // A nub (`M2 14h2`) and an eye (`M15 13v2`): straight strokes.
    expect(enclosesArea(stubPath([2, 14], [4, 14]))).toBe(false);
    expect(enclosesArea(stubPath([15, 13], [15, 15]))).toBe(false);
  });

  test('accepts a path that returns to its start, with or without a `Z`', () => {
    // `LuBug`'s shell closes on itself and carries no `Z`, so a `Z` test would
    // wrongly drop it.
    expect(enclosesArea(stubPath([12, 20], [12, 20]))).toBe(true);
  });

  test('treats a rect as enclosing area without measuring it', () => {
    const rect = Object.create(SVGRectElement.prototype) as Element;
    expect(enclosesArea(rect)).toBe(true);
  });
});
