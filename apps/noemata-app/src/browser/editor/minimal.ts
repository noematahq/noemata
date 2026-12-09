/**
 * Layout metrics for the editor's `minimal` mode, shared with hosts that size a
 * content-fit editor (e.g. a notebook block cell). Plain constants, kept out of
 * `editor.tsx` so that component file only exports components (Fast Refresh).
 */

/**
 * Left inset — and matching top padding — for `minimal` mode: the gap between
 * the editor frame and the source, wide enough that the per-line error icon
 * isn't clipped. Matches the `lg` spacing a host puts on the surrounding cell
 * regions, so header, source and result share one left edge. A Monaco editor
 * metric in raw pixels, not a CSS value the spacing scale governs.
 */
export const MINIMAL_GUTTER_WIDTH = 16;

/**
 * Line height in `minimal` mode. Taller than the ~19px Monaco default for the
 * 14px font, so each line has a little vertical breathing room and the
 * active-line highlight sits off the text rather than hugging it. Exported so a
 * host can size a content-fit editor exactly.
 */
export const MINIMAL_LINE_HEIGHT = 22;
