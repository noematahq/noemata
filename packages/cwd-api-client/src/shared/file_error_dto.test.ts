import { describe, expect, it } from 'vitest';
import { encodeFileError } from './file_error_dto.ts';

describe('encodeFileError', () => {
  it('encodes a bulk failure with the distinct messages of its errors', () => {
    const timeout = new Error('Timeout error.');
    const unknownTable = new Error(
      'Unknown table expression identifier noemata.noemata_file_blobs',
    );
    expect(
      encodeFileError(
        new AggregateError([timeout, timeout, unknownTable], '3 operations failed in bulk'),
      ),
    ).toEqual({
      name: 'AggregateError',
      message: [
        '2 errors:',
        '  - Timeout error.',
        '  - Unknown table expression identifier noemata.noemata_file_blobs',
      ].join('\n'),
    });
  });
});
