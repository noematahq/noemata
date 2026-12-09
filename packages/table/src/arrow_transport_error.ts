/** An invalid or unsupported internal Arrow transport packet. */
export class ArrowTransportError extends Error {
  override readonly name = 'ArrowTransportError';

  static is(error: unknown): error is ArrowTransportError {
    return error instanceof ArrowTransportError;
  }
}
