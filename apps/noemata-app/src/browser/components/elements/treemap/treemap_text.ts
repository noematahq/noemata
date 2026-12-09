import { measureText } from '../util/measure_text.ts';

/**
 * Trim `text` so that, with an ellipsis suffix if needed, it fits
 * within `maxPx`. Binary-search over prefix lengths so cost stays
 * O(log n · measure).
 */
export function truncateForWidth(
  text: string,
  maxPx: number,
  fontSize: number,
  fontWeight: number,
): string {
  if (maxPx <= 0) {
    return '';
  }
  const font = { size: fontSize, weight: fontWeight };
  if (measureText(text, font) <= maxPx) {
    return text;
  }
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const candidate = `${text.slice(0, mid)}…`;
    if (measureText(candidate, font) <= maxPx) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo === 0 ? '' : `${text.slice(0, lo)}…`;
}
