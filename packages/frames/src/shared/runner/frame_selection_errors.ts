/** One or more selected ids that match no routable target. */
export class UnknownFrameSelectionError extends Error {
  /** The unmatched ids, sorted — for a caller composing its own message. */
  readonly ids: readonly string[];

  constructor(ids: readonly string[]) {
    super(
      `No routable frame or page is addressed by ${ids.map((id) => `"${id}"`).join(', ')}. ` +
        'An id is a route, `{Param}` segments included ' +
        '(e.g. "@claude_code/sessions/{SessionId}/timeline").',
    );
    this.name = 'UnknownFrameSelectionError';
    this.ids = ids;
  }

  static is(error: unknown): error is UnknownFrameSelectionError {
    return error instanceof UnknownFrameSelectionError;
  }
}
