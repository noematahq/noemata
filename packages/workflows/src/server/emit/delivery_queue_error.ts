/** Invalid delivery queue limits. */
export class DeliveryQueueError extends Error {
  override readonly name = 'DeliveryQueueError';

  static is(error: unknown): error is DeliveryQueueError {
    return error instanceof DeliveryQueueError;
  }
}
