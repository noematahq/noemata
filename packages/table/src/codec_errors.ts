import { describeValue } from '@noemata/table/describe_value.ts';

/**
 * Raised when a {@link ValueCodec} fails to decode a stored (physical)
 * cell into its logical value — e.g. malformed JSON under the `json`
 * codec. Decode is lazy, so this surfaces when the offending cell is
 * first read, locating it by row index and a short sample.
 */
export class CodecDecodeError extends Error {
  readonly codec: string;
  readonly index: number;
  readonly sample: string;

  constructor(options: { codec: string; index: number; physical: unknown; cause: unknown }) {
    const sample = describeValue(options.physical);
    super(`Codec "${options.codec}" failed to decode value at row ${options.index} (${sample})`, {
      cause: options.cause,
    });
    this.name = 'CodecDecodeError';
    this.codec = options.codec;
    this.index = options.index;
    this.sample = sample;
  }

  static is(error: unknown): error is CodecDecodeError {
    return error instanceof CodecDecodeError;
  }
}

/**
 * Raised when a {@link ValueCodec} fails to encode a logical value into
 * its physical (stored) form — e.g. a value `JSON.stringify` rejects.
 * Encode is eager (at column construction), so this locates the
 * offending row at build time.
 */
export class CodecEncodeError extends Error {
  readonly codec: string;
  readonly index: number;
  readonly sample: string;

  constructor(options: { codec: string; index: number; value: unknown; cause: unknown }) {
    const sample = describeValue(options.value);
    super(`Codec "${options.codec}" failed to encode value at row ${options.index} (${sample})`, {
      cause: options.cause,
    });
    this.name = 'CodecEncodeError';
    this.codec = options.codec;
    this.index = options.index;
    this.sample = sample;
  }

  static is(error: unknown): error is CodecEncodeError {
    return error instanceof CodecEncodeError;
  }
}
