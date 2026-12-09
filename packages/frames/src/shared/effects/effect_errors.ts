/**
 * One emit projection (one child of a `multi`, or the single emit) failed to
 * build its records — an unreadable `time`, a severity outside the four
 * values, a NULL id, a non-numeric metric reading. Delivery reports this
 * asynchronously and preserves successful sibling projections.
 */
export class EmitProjectionError extends Error {
  readonly projectionIndex: number;
  /** The failing child's event name (logs) or metric name (metric kinds). */
  readonly label: string;

  constructor(projectionIndex: number, label: string, cause: unknown) {
    super(
      `@expr/emit: projection ${projectionIndex} (${label}) failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = 'EmitProjectionError';
    this.projectionIndex = projectionIndex;
    this.label = label;
  }

  static is(error: unknown): error is EmitProjectionError {
    return error instanceof EmitProjectionError;
  }
}

/**
 * An emit configuration that the schema cannot reject (a cross-field rule)
 * but that would produce wrong records — surfaced when the props are
 * planned, before anything is emitted.
 */
export class EmitConfigError extends Error {
  constructor(message: string) {
    super(`@expr/emit: ${message}`);
    this.name = 'EmitConfigError';
  }

  static is(error: unknown): error is EmitConfigError {
    return error instanceof EmitConfigError;
  }
}

/** An effect compiled with no trigger context — no trigger host seeded one. */
export class EffectOutsideTriggerError extends Error {
  constructor(effectType: string) {
    super(
      `${effectType} executes only inside a triggered run — a trigger host (the workflow ` +
        `executor today) seeds its trigger context; frames and previews evaluate the pure prefix only`,
    );
    this.name = 'EffectOutsideTriggerError';
  }

  static is(error: unknown): error is EffectOutsideTriggerError {
    return error instanceof EffectOutsideTriggerError;
  }
}
