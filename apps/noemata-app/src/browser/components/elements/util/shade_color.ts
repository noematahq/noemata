import { parseRgb } from './contrast_text.ts';

function toHex(channel: number): string {
  return Math.round(Math.min(255, Math.max(0, channel)))
    .toString(16)
    .padStart(2, '0');
}

/**
 * Shift a color's lightness by `amount` in [-1, 1]: positive mixes toward white
 * (lighter), negative toward black (darker). Used to give hierarchy nodes that
 * share a group hue slightly distinct shades. Returns the input unchanged when
 * it can't be parsed.
 */
export function shadeColor(color: string, amount: number): string {
  if (amount === 0) {
    return color;
  }
  const rgb = parseRgb(color);
  if (!rgb) {
    return color;
  }
  const target = amount > 0 ? 255 : 0;
  const ratio = Math.abs(amount);
  const [r, g, b] = rgb.map((channel) => channel + (target - channel) * ratio);
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}
