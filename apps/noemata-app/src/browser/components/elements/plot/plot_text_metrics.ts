import { measureText, type TextFont } from '../util/measure_text.ts';

/** The plot's base font size in px — the SVG's own style, and what labels measure against. */
export const PLOT_FONT_SIZE = 11;

/**
 * Measures text as the chart will paint it: at the plot's font size, in the
 * font stack `element` inherits (which is what the SVG inherits too). The font
 * is read on first use, not on construction — reading it forces a style
 * recalculation, and a chart with nothing to measure shouldn't pay for one.
 */
export function createTextMeasurer(element: Element): (text: string) => number {
  let font: TextFont | undefined;
  return (text) =>
    measureText(
      text,
      (font ??= { size: PLOT_FONT_SIZE, family: getComputedStyle(element).fontFamily }),
    );
}
