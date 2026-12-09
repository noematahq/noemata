import { Readable, PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readSecretStream } from './read_secret_input.ts';
let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => {
  lifetime.abort();
});
it('preserves exact UTF-8 input across chunk boundaries', async () => {
  const value = ' token-🦊 \n';
  const bytes = Buffer.from(value);
  expect(
    await readSecretStream(
      Readable.from([bytes.subarray(0, 9), bytes.subarray(9)]),
      lifetime.signal,
    ),
  ).toBe(value);
});
it('bounds streamed input and closes the reader', async () => {
  const stream = Readable.from([Buffer.alloc(65537, 120)]);
  await expect(readSecretStream(stream, lifetime.signal)).rejects.toThrow('exceeds 64 KiB');
  expect(stream.destroyed).toBe(true);
});
it('cancels a blocked input read', async () => {
  const stream = new PassThrough();
  const result = readSecretStream(stream, lifetime.signal);
  const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
  lifetime.abort();
  await rejected;
  expect(stream.destroyed).toBe(true);
});
