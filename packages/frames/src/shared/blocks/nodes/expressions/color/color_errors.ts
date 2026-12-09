/**
 * An `@expr/color` scale whose `domain` or `range` cannot produce tones: a
 * domain that is not a strictly ascending list of numbers, or a threshold
 * `range` whose length does not match its step count.
 */
export class ExprColorScaleError extends Error {
  constructor(detail: string) {
    super(`@expr/color: ${detail}`);
    this.name = 'ExprColorScaleError';
  }

  static is(error: unknown): error is ExprColorScaleError {
    return error instanceof ExprColorScaleError;
  }
}

/**
 * An `@expr/color` palette has an alias that conflicts with an entry name or
 * targets a value the palette does not define.
 */
export class ExprColorPaletteError extends Error {
  constructor(detail: string) {
    super(`@expr/color: ${detail}`);
    this.name = 'ExprColorPaletteError';
  }

  static is(error: unknown): error is ExprColorPaletteError {
    return error instanceof ExprColorPaletteError;
  }
}
