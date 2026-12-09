import { expect, it } from 'vitest';
import { appendASTError, readASTError } from './ast_error_codec.ts';
import {
  ASTFormatMismatchError,
  ASTRegionDisposedError,
  ASTStaleFragmentError,
  ASTSyncError,
  DuplicateASTRegionError,
  UnknownASTChunkError,
  UnknownASTRegionError,
} from './ast_errors.ts';

it('rebuilds each error of a holder and a reader from its values, after other values of an answer', () => {
  const errors = [
    new ASTStaleFragmentError(7),
    new ASTRegionDisposedError(8),
    new DuplicateASTRegionError(9),
    new UnknownASTRegionError(10),
    new UnknownASTChunkError(11, 3),
    new ASTSyncError('the number of regions is -1'),
    new ASTFormatMismatchError('clickhouse'),
    new ASTFormatMismatchError(null),
  ];
  const rebuilt = errors.map((error) => {
    const values: unknown[] = ['answer'];
    const appended = appendASTError(values, error);
    const read = readASTError(structuredClone(values), 1);
    return {
      appended,
      sameClass: read.constructor === error.constructor,
      name: read.name,
      message: read.message === error.message,
    };
  });
  expect(rebuilt).toEqual(
    errors.map((error) => ({ appended: true, sameClass: true, name: error.name, message: true })),
  );
});

it('appends no other error', () => {
  const values: unknown[] = [];
  expect({ appended: appendASTError(values, new RangeError('other')), values }).toEqual({
    appended: false,
    values: [],
  });
});
