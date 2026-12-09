import { describeValue } from '@noemata/table/describe_value.ts';

/**
 * The value given to `@block/from_block_json` is neither a block, a list of
 * blocks, JSON text holding one, nor `null`.
 */
export class InvalidBlockJSONError extends Error {
  readonly value: unknown;

  constructor(value: unknown, options?: { cause?: unknown }) {
    super(
      `@block/from_block_json expected a block, a list of blocks, or JSON text holding one, ` +
        `but got ${describeValue(value)}.`,
      options,
    );
    this.name = 'InvalidBlockJSONError';
    this.value = value;
  }

  static is(error: unknown): error is InvalidBlockJSONError {
    return error instanceof InvalidBlockJSONError;
  }
}
