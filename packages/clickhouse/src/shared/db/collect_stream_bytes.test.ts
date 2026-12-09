import { describe, expect, it } from 'vitest';
import { collectStreamBytes } from './collect_stream_bytes.ts';

const CHUNKS = [new Uint8Array([1, 2, 3]), new Uint8Array([4]), new Uint8Array([5, 6])];

function readableStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

async function* asyncIterable(chunks: Uint8Array[]): AsyncIterable<Uint8Array> {
  for (const chunk of chunks) {
    yield chunk;
  }
}

describe('collectStreamBytes', () => {
  it('concatenates a ReadableStream, which is not async-iterable in every engine', async () => {
    expect([...(await collectStreamBytes(readableStream(CHUNKS)))]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('concatenates an async iterable', async () => {
    expect([...(await collectStreamBytes(asyncIterable(CHUNKS)))]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it.each([
    ['ReadableStream', () => readableStream([])],
    ['async iterable', () => asyncIterable([])],
  ])('returns an empty buffer for an empty %s', async (_name, make) => {
    expect((await collectStreamBytes(make())).byteLength).toBe(0);
  });

  it('does not depend on Symbol.asyncIterator being present on the stream', async () => {
    const stream = readableStream(CHUNKS);
    // WebKit ships no `ReadableStream.prototype[Symbol.asyncIterator]`; emulate
    // that engine so the reader path is what gets exercised here.
    Object.defineProperty(stream, Symbol.asyncIterator, { value: undefined });
    expect([...(await collectStreamBytes(stream))]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('releases the reader so the caller can still cancel the stream', async () => {
    const stream = readableStream(CHUNKS);
    await collectStreamBytes(stream);
    await expect(stream.cancel()).resolves.toBeUndefined();
  });
});
