/** Ends the dependent preview branch because an effect's response is unavailable. */
export class PreviewStop extends Error {
  constructor() {
    super('Preview stopped before an external response');
    this.name = 'PreviewStop';
  }

  static is(error: unknown): boolean {
    if (error instanceof PreviewStop) {
      return true;
    }
    if (error instanceof AggregateError) {
      return error.errors.length > 0 && error.errors.every(PreviewStop.is);
    }
    return error instanceof Error && error.cause !== undefined && PreviewStop.is(error.cause);
  }
}
