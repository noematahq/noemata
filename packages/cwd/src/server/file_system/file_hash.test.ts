import { describe, expect, expectTypeOf, it } from 'vitest';
import { hashVectors } from '../../shared/file_system/testing/file_hash_vectors.ts';
import { hashFileContents } from './file_hash.ts';
import type { hashFileContents as declared } from '#file_hash';

describe('hashFileContents', () => {
  it('produces the pinned SHA-256 hex for every vector', () => {
    const { actual, expected } = hashVectors(hashFileContents);

    expect(actual).toEqual(expected);
  });

  it('matches the #file_hash declaration', () => {
    expectTypeOf(hashFileContents).toEqualTypeOf<typeof declared>();
  });
});
