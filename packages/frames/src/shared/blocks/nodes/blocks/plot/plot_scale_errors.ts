/**
 * Thrown when an authored `scales.x` / `scales.y` `type` contradicts the scale a
 * mark's Plot channel requires — a bar's category axis and a cell's two axes are
 * `band` by construction. Without this, Plot rejects the combination from deep
 * inside `Plot.plot()` (`scale incompatible with channel: utc !== band`), which
 * surfaces as an unattributed render crash rather than a pointer at the plot.
 */
export class BlockPlotScaleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockPlotScaleError';
  }

  static is(value: unknown): value is BlockPlotScaleError {
    return value instanceof BlockPlotScaleError;
  }
}
