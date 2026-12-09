import type { FileContents } from '../file_contents.ts';

/**
 * Pinned digests cover empty and binary inputs, UTF-8 including an unpaired
 * surrogate, embedded NUL, whitespace, line endings, and the SHA-256 block
 * boundary. Text hashing encodes an unpaired surrogate as U+FFFD.
 *
 * The digests were computed with `node:crypto`. They are a wire contract: a
 * changed digest invalidates every stored `ifMatch` baseline.
 */
export const FILE_HASH_VECTORS: Readonly<Record<string, readonly [input: string, hex: string]>> = {
  empty: ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ascii: ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  'trailing newline': [
    'hello\n',
    '5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03',
  ],
  CRLF: ['a\r\nb', '18745f36a05e29072709042d6062ce54f1b08ff36c27ba80c39f81fb010c8ce2'],
  'surrounding whitespace': [
    '  padded  ',
    '3d4a55719d2ebc89e0e90d5c6ca663ba4871cb0aa98603cf716bf343db149465',
  ],
  'multi-byte UTF-8': [
    'héllo wörld \u{1F30D}',
    '701aea0197ece166311a45663e52d5d580e3b5ff116dfda2724ad928e51a834a',
  ],
  'lone surrogate': ['\uD800', '83d544ccc223c057d2bf80d3f2a32982c32c3c0db8e2674820da5064783fb097'],
  'NUL byte': ['a\u0000b', '59b271ae1bbcb1d31d41929817f4b16fb439eb4f31520b5ad1d5ce98920a7138'],
  'one SHA-256 block (64 bytes)': [
    'x'.repeat(64),
    '7ce100971f64e7001e8fe5a51973ecdfe1ced42befe7ee8d5fd6219506b5393c',
  ],
  'one byte past a block (65 bytes)': [
    'x'.repeat(65),
    '9537c5fdf120482f7d58d25e9ed583f52c02b4e304ea814db1633ad565aed7e9',
  ],
};

/** The SHA-256 hex of the bytes `[0, 1, 2, 255, 254, 128]`, derived with `node:crypto`. */
const BINARY_HEX = '3398f34271a12bcc61b468edfbf7b6e482b348b35d831bc8432ebbb0c922b711';

/**
 * Returns the hash of each vector and of a binary input next to the pinned
 * digests, as `{ actual, expected }` for one `toEqual`.
 */
export function hashVectors(hash: (contents: FileContents) => string): {
  actual: Record<string, string>;
  expected: Record<string, string>;
} {
  const binary = new Uint8Array([0, 1, 2, 255, 254, 128]);
  return {
    actual: {
      ...Object.fromEntries(
        Object.entries(FILE_HASH_VECTORS).map(([name, [input]]) => [name, hash({ string: input })]),
      ),
      binary: hash({ binary }),
    },
    expected: {
      ...Object.fromEntries(
        Object.entries(FILE_HASH_VECTORS).map(([name, [, hex]]) => [name, hex]),
      ),
      binary: BINARY_HEX,
    },
  };
}
