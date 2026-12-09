/** A box in CSS pixels, as `getBoundingClientRect` reports one. */
export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where each capture is drawn, and the size of the image that holds them all. */
export interface CaptureLayout {
  positions: Array<{ x: number; y: number }>;
  width: number;
  height: number;
}

/**
 * Returns image positions for the captured blocks. Each block moves up until
 * it is `gap` below a block that overlaps it horizontally, then left until it
 * is `gap` right of a block that overlaps it vertically. The passes repeat
 * until no block moves. Two blocks from different rows of the page end up
 * side by side when nothing on the page separates them. A block never moves
 * down or right, so blocks closer together than `gap` keep their distance.
 */
export function layoutCaptures(rects: readonly CaptureRect[], gap: number): CaptureLayout {
  // Copied field by field: a `DOMRect` keeps its fields on its prototype, so
  // spreading one gives an empty object.
  const boxes = rects.map(({ x, y, width, height }) => ({ x, y, width, height }));
  const minX = Math.min(...boxes.map((box) => box.x));
  const minY = Math.min(...boxes.map((box) => box.y));
  for (const box of boxes) {
    box.x -= minX;
    box.y -= minY;
  }
  // Each pass can enable the other. Three alternations settle every layout
  // seen in practice; the bound keeps a pathological one from looping.
  for (let pass = 0; pass < 10; pass += 1) {
    const moved = compact(boxes, 'y', gap) || compact(boxes, 'x', gap);
    if (!moved) {
      break;
    }
  }
  return {
    positions: boxes.map(({ x, y }) => ({ x, y })),
    width: boxes.length === 0 ? 0 : Math.max(...boxes.map((box) => box.x + box.width)),
    height: boxes.length === 0 ? 0 : Math.max(...boxes.map((box) => box.y + box.height)),
  };
}

/**
 * Moves each box towards zero on `axis` until it is `gap` from a box placed
 * before it that overlaps it on the other axis. Returns whether a box moved.
 */
function compact(boxes: CaptureRect[], axis: 'x' | 'y', gap: number): boolean {
  const cross = axis === 'x' ? 'y' : 'x';
  const size = axis === 'x' ? 'width' : 'height';
  const crossSize = axis === 'x' ? 'height' : 'width';
  const order = [...boxes].sort((a, b) => a[axis] - b[axis] || a[cross] - b[cross]);
  const placed: CaptureRect[] = [];
  let moved = false;
  for (const box of order) {
    let position = 0;
    for (const other of placed) {
      const overlaps =
        other[cross] < box[cross] + box[crossSize] && box[cross] < other[cross] + other[crossSize];
      if (overlaps) {
        position = Math.max(position, other[axis] + other[size] + gap);
      }
    }
    if (position < box[axis]) {
      box[axis] = position;
      moved = true;
    }
    placed.push(box);
  }
  return moved;
}
