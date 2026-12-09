/**
 * A source guarded by `oneEmission` emitted a second value. The consumer
 * settles on exactly one value per subscription, so a second emission
 * breaks that invariant and must surface as an error.
 */
export class SecondEmissionError extends Error {
  constructor(source: string) {
    super(`${source} emitted a second value where exactly one is consumed.`);
    this.name = 'SecondEmissionError';
  }

  static is(error: unknown): error is SecondEmissionError {
    return error instanceof SecondEmissionError;
  }
}
