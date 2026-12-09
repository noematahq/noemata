/**
 * How far a path's end may sit from its start and still count as closed, in
 * user units. Lucide's closed outlines return exactly to their start, so this
 * only absorbs rounding; the open strokes it rejects miss by 2 units or more.
 */
const CLOSE_TOLERANCE = 0.01;

/**
 * Whether a shape encloses an area worth filling. A `rect`/`circle`/`polygon`
 * always does; a `path` only when it returns to where it started.
 *
 * SVG closes an open path implicitly when filling it, which invents a shape the
 * glyph never draws — `LuBot`'s antenna (`M12 8V4H8`) becomes a filled triangle,
 * and `LuMaximize`'s corners become wedges. Testing the geometry rather than a
 * trailing `Z` keeps `LuBug`'s shell filled, which closes on itself without one.
 *
 * Needs real SVG measurement, so it only discriminates in a browser: a DOM that
 * stubs `getTotalLength` reports every shape as closed.
 */
export function enclosesArea(shape: Element): boolean {
  if (!(shape instanceof SVGPathElement)) {
    return true;
  }
  const length = shape.getTotalLength();
  const start = shape.getPointAtLength(0);
  const end = shape.getPointAtLength(length);
  return Math.hypot(start.x - end.x, start.y - end.y) <= CLOSE_TOLERANCE;
}
