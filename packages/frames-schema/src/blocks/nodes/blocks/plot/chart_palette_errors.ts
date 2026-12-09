/**
 * Thrown when a colour scale authors `range: { palette }` together with a
 * `domain` value the named palette does not define — the palette is keyed, so
 * every domain value must be one of its entries for the colours to mean
 * anything.
 */
export class BlockPlotPaletteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockPlotPaletteError';
  }

  static is(value: unknown): value is BlockPlotPaletteError {
    return value instanceof BlockPlotPaletteError;
  }
}
