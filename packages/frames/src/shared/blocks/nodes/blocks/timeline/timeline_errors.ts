/**
 * A timeline channel that cannot be read from the resolved rows — a channel
 * that names no column of the events table. Surfaces as the
 * block's error state with the authored fix in the message.
 */
export class TimelineChannelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TimelineChannelError';
  }

  static is(error: unknown): error is TimelineChannelError {
    return error instanceof TimelineChannelError;
  }
}
