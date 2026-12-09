import { describe, expect, it } from 'vitest';
import { hashFileContents, withHash } from './file_hash.ts';
import { FILE_HASH_VECTORS, hashVectors } from './testing/file_hash_vectors.ts';

describe('hashFileContents', () => {
  it('produces the pinned SHA-256 hex for every vector', () => {
    const { actual, expected } = hashVectors(hashFileContents);

    expect(actual).toEqual(expected);
  });

  it('round-trips losslessly through JSON', () => {
    const hash = hashFileContents({ string: 'some content' });

    expect(JSON.parse(JSON.stringify(hash))).toBe(hash);
  });
});

describe('withHash', () => {
  it('fills in a missing hash and leaves an existing one alone', () => {
    const computed = withHash({ contents: { string: 'abc' } });
    const preset = withHash({ contents: { string: 'abc' }, hash: 'already-set' });

    expect([computed.hash, preset.hash]).toEqual([FILE_HASH_VECTORS.ascii[1], 'already-set']);
  });
});
