/**
 * Width in CSS pixels of text as the browser will actually paint it, for the
 * renderers that lay out their own text — a treemap deciding whether a label
 * fits its cell, a bar chart deciding whether a band's name fits its bar.
 * Backed by `canvas.measureText`, which beats an average-char-width heuristic
 * by enough to change those decisions.
 */

/** One canvas for the whole app: `measureText` needs no per-call state. */
let measureCtx: CanvasRenderingContext2D | null | undefined;

function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (measureCtx === undefined) {
    measureCtx = document.createElement('canvas').getContext('2d');
  }
  return measureCtx;
}

let bodyFontFamily: string | null = null;

/** The document's own font stack — the default for text that inherits it. */
function getBodyFontFamily(): string {
  if (bodyFontFamily === null) {
    bodyFontFamily = getComputedStyle(document.body).fontFamily || 'sans-serif';
  }
  return bodyFontFamily;
}

/** Average glyph width as a fraction of the font size, for the canvas-less fallback. */
const FALLBACK_GLYPH_RATIO = 0.6;

export interface TextFont {
  size: number;
  weight?: number;
  /** Defaults to the document body's stack; pass one to measure in another. */
  family?: string;
}

/** The font the shared context is currently set to — assigning re-parses it. */
let currentFont: string | null = null;

/**
 * Width of `text` at `font`. Falls back to a per-glyph estimate where no 2D
 * canvas exists (jsdom), so callers lay out from an approximation rather than
 * not at all.
 */
export function measureText(text: string, font: TextFont): number {
  const ctx = getMeasureCtx();
  if (!ctx) {
    return text.length * font.size * FALLBACK_GLYPH_RATIO;
  }
  // The engine re-parses the shorthand on every assignment, which dominates a
  // short measurement — and callers measure in runs at one font (a treemap's
  // binary search, a chart's labels).
  const spec = `${font.weight ?? 400} ${font.size}px ${font.family ?? getBodyFontFamily()}`;
  if (spec !== currentFont) {
    ctx.font = spec;
    currentFont = spec;
  }
  return ctx.measureText(text).width;
}
