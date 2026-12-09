/** The two candidates a readable ink is chosen between. */
export interface ContrastInks {
  /** The page foreground — the ink that reads on a light fill. */
  fg: string;
  /** The page background — the knockout that reads on a dark or saturated one. */
  bg: string;
}

/** `parseRgb` reads hex and `rgb()`, so the two extremes are spelled that way. */
const BLACK_ON_WHITE: ContrastInks = { fg: '#000000', bg: '#ffffff' };

const identity = (color: string): string => color;

/** Relative luminance (WCAG) of a `#rgb` / `#rrggbb` / `rgb()` colour, or `null`. */
function relativeLuminance(color: string): number | null {
  const channels = parseRgb(color);
  if (channels === null) {
    return null;
  }
  const [r, g, b] = channels.map((value) => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two relative luminances. */
function contrastRatio(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function luminanceOf(
  color: string | null,
  resolve: (color: string) => string | null,
): number | null {
  if (color === null) {
    return null;
  }
  const resolved = resolve(color);
  return resolved === null ? null : relativeLuminance(resolved);
}

/**
 * Which of two inks to draw text in over `over`: whichever contrasts with it
 * better. Contrast *ratio*, not plain luminance distance — the difference is
 * what puts dark text on a mid-tone yellow, where white is nominally further
 * away but unreadable.
 *
 * `resolve` turns a colour that may be a theme token into a concrete one; the
 * ink returned is always the caller's own string, so a token stays a token. A
 * colour that resolves to nothing measurable falls back to `inks.bg`, the
 * knockout that reads on the saturated fills a chart usually carries.
 */
export function pickInk(
  over: string | null,
  inks: ContrastInks,
  resolve: (color: string) => string | null,
): string {
  const base = luminanceOf(over, resolve);
  const fg = luminanceOf(inks.fg, resolve);
  const bg = luminanceOf(inks.bg, resolve);
  if (base === null || fg === null || bg === null) {
    return inks.bg;
  }
  return contrastRatio(fg, base) >= contrastRatio(bg, base) ? inks.fg : inks.bg;
}

/**
 * Pick a readable foreground color for text drawn over `color`, from the
 * `#hex` or `rgb(...)` string a color scale returns — black or white, by
 * contrast ratio. Returns `null` when parsing fails so callers can fall back
 * to a theme-aware token.
 */
export function contrastText(color: string): string | null {
  return relativeLuminance(color) === null ? null : pickInk(color, BLACK_ON_WHITE, identity);
}

/**
 * Parse a `#hex` (3- or 6-digit) or `rgb(...)` color into `[r, g, b]` channels
 * (0–255), or `null` when the string isn't one of those forms.
 */
export function parseRgb(color: string): [number, number, number] | null {
  if (color.startsWith('#')) {
    const hex = color.slice(1);
    if (hex.length === 6) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
      ];
    }
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
      ];
    }
    return null;
  }
  if (color.startsWith('rgb')) {
    const match = color.match(/-?\d+(\.\d+)?/g);
    if (!match || match.length < 3) {
      return null;
    }
    return [parseFloat(match[0]), parseFloat(match[1]), parseFloat(match[2])];
  }
  return null;
}
