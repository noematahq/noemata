import { describe, expect, it } from 'vitest';
import { collectGarbage } from '@noemata/dev-config/testing/collect_garbage.ts';
import {
  ASTAdoptedRegionError,
  ASTDetachedRegionError,
  ASTKeptRegionResetError,
  ASTRegionDisposedError,
  ASTStaleFragmentError,
  UnknownASTChunkError,
} from './ast_errors.ts';
import type { ASTFragment } from './ast_fragment.ts';
import { ASTReader } from './ast_reader.ts';
import { ASTRegion, astRegionBytes } from './ast_region.ts';
import { AST_CHUNK_SPAN, AST_FRAGMENT_ROOT, astChunkOf, astPayload } from './ast_words.ts';
import { ASTWriter } from './ast_writer.ts';
import { adoptRegion, createRegionOf, regionBuffers } from './testing/plain_region.ts';

const TEXT = 8;

/** Writes a fragment whose root is a record of `TEXT` with the string `text` in field 0. */
function writeText(writer: ASTWriter, text: string) {
  return writer.fragment((draft, value) => {
    const record = draft.record(TEXT, 1);
    draft.put(record, 0, draft.string(value));
    return record;
  }, text);
}

/** The string in field 0 of the root of the fragment at `offset` of `region`. */
function readText(region: ASTRegion, offset: number): string | undefined {
  const reader = new ASTReader([region]);
  return reader.string(0, astPayload(region.word(offset + 6)), 0, 0);
}

describe.each([
  { memory: 'SharedArrayBuffer', shared: true },
  { memory: 'ArrayBuffer', shared: false },
])('ASTRegion of $memory chunks', ({ shared }) => {
  it('grows by adding chunks and keeps every fragment where it was written', () => {
    using region = createRegionOf(shared, false);
    const writer = new ASTWriter(region);
    const fragments = Array.from({ length: 4000 }, (_, index) =>
      writeText(writer, `text ${index % 500}`),
    );
    const buffers = regionBuffers(region);
    expect({
      chunks: buffers.length,
      sharedBuffers: buffers.every((buffer) => !(buffer instanceof ArrayBuffer)),
      bytes: region.bytes === buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0),
      firstChunkBytes: buffers[0]!.byteLength,
      texts: fragments.every(
        (fragment, index) => readText(region, fragment.offset) === `text ${index % 500}`,
      ),
    }).toEqual({
      chunks: 6,
      sharedBuffers: shared,
      bytes: true,
      firstChunkBytes: 4096,
      texts: true,
    });
  });

  it('places a fragment larger than the span of one chunk index in one chunk', () => {
    using region = createRegionOf(shared, false);
    const writer = new ASTWriter(region);
    const small = writeText(writer, 'small');
    const large = writer.fragment((draft) => draft.list(AST_CHUNK_SPAN + 10), null);
    const after = writeText(writer, 'after');
    expect({
      largeChunk: astChunkOf(large.offset),
      largeEndChunk: astChunkOf(large.offset + large.length - 1),
      sameGeneration:
        region.generation(astChunkOf(large.offset)) ===
        region.generation(astChunkOf(large.offset + large.length - 1)),
      afterChunk: astChunkOf(after.offset),
      texts: [readText(region, small.offset), readText(region, after.offset)],
    }).toEqual({
      largeChunk: 1,
      largeEndChunk: 2,
      sameGeneration: true,
      // The large chunk takes two chunk indexes and has room left at the second.
      afterChunk: 2,
      texts: ['small', 'after'],
    });
  });

  it('frees a chunk by changing its generation and writes later fragments into it', () => {
    using region = createRegionOf(shared, true);
    const writer = new ASTWriter(region);
    const fragments = Array.from({ length: 600 }, (_, index) => writeText(writer, `t${index}`));
    const first = astChunkOf(fragments[0]!.offset);
    const last = astChunkOf(fragments.at(-1)!.offset);
    const before = region.generation(first);
    region.free(first);
    // These fill the chunk the region writes into, then the freed chunk, then new chunks.
    const later = Array.from({ length: 3000 }, (_, index) => writeText(writer, `again ${index}`));
    expect({
      chunks: [first, last],
      generationChanged: region.generation(first) !== before,
      otherGeneration: region.generation(last),
      freePoint: region.freePoint,
      reused: later.some((fragment) => astChunkOf(fragment.offset) === first),
      texts: later.every(
        (fragment, index) => readText(region, fragment.offset) === `again ${index}`,
      ),
    }).toEqual({
      chunks: [0, 3],
      generationChanged: true,
      otherGeneration: 0,
      freePoint: 1,
      reused: true,
      texts: true,
    });
  });

  it('changes every generation when it is disposed, and refuses a later write', () => {
    const region = createRegionOf(shared, false);
    const writer = new ASTWriter(region);
    writeText(writer, 'a');
    const generation = new Int32Array(regionBuffers(region)[0]!);
    const before = generation[0];
    region[Symbol.dispose]();
    expect({
      disposed: region.disposed,
      generationChanged: generation[0] !== before,
      bytes: region.bytes,
    }).toEqual({ disposed: true, generationChanged: true, bytes: 0 });
    expect(() => writeText(writer, 'b')).toThrow(ASTRegionDisposedError);
    expect(() => region.word(0)).toThrow(ASTRegionDisposedError);
    expect(() => region.generation(0)).toThrow(ASTRegionDisposedError);
    expect(() => region.reset()).toThrow(ASTRegionDisposedError);
  });

  it('frees every chunk at a reset and writes later fragments into the same buffers', () => {
    using region = createRegionOf(shared, false);
    const writer = new ASTWriter(region);
    const fragments = Array.from({ length: 900 }, (_, index) => writeText(writer, `t${index}`));
    const buffers = regionBuffers(region);
    const point = region.freePoint;
    region.reset();
    const later = Array.from({ length: 900 }, (_, index) => writeText(writer, `u${index}`));
    expect({
      chunks: buffers.length,
      generations: buffers.map((_, chunk) => region.generation(chunk)),
      stale: fragments.every((fragment) => {
        try {
          fragment.check();
          return false;
        } catch (error) {
          return ASTStaleFragmentError.is(error);
        }
      }),
      sameBuffers: regionBuffers(region).every((buffer, index) => buffer === buffers[index]),
      sameOffsets: later.every((fragment, index) => fragment.offset === fragments[index]!.offset),
      texts: later.every((fragment, index) => readText(region, fragment.offset) === `u${index}`),
      frees: region.freePoint - point,
    }).toEqual({
      chunks: 4,
      generations: [1, 1, 1, 1],
      stale: true,
      sameBuffers: true,
      sameOffsets: true,
      texts: true,
      frees: 4,
    });
  });

  it('drops the chunks beyond 256 KiB at a reset, and a fragment of a dropped chunk stays stale', () => {
    using region = createRegionOf(shared, false);
    const writer = new ASTWriter(region);
    const small = Array.from({ length: 600 }, (_, index) => writeText(writer, `t${index}`));
    // A fragment that takes more than one chunk span of words.
    const large = writeText(writer, 'x'.repeat(600_000));
    const before = { bytes: region.bytes, indexes: region.indexCount, empty: region.empty };
    const point = region.freePoint;
    const largeGeneration = large.generation;
    // The large chunk takes several chunk indexes, from this one.
    const largeFirst = region.chunkAt(large.offset).index;
    region.reset();
    const trimmed = { bytes: region.bytes, indexes: region.indexCount, empty: region.empty };
    const stale = (fragment: ASTFragment): unknown => {
      try {
        fragment.check();
        return fragment.stale;
      } catch (error) {
        return [fragment.stale, ASTStaleFragmentError.is(error)];
      }
    };
    const staleBefore = [stale(small[0]!), stale(large)];
    // The region grows again over the dropped indexes.
    const later = Array.from({ length: 4000 }, (_, index) => writeText(writer, `u${index}`));
    const reusing = later.filter((fragment) => astChunkOf(fragment.offset) >= largeFirst);
    expect({
      before: { ...before, bytes: before.bytes > 1_200_000 },
      trimmed,
      frees: region.freePoint - point > before.indexes - trimmed.indexes,
      staleBefore,
      staleAfter: [stale(small[0]!), stale(large)],
      // A chunk that takes a dropped index starts above the generation of the dropped chunk.
      reusedIndex: reusing.length > 0,
      newGeneration: reusing.every((fragment) => fragment.generation > largeGeneration),
      texts: later.every((fragment, index) => readText(region, fragment.offset) === `u${index}`),
    }).toEqual({
      before: { bytes: true, indexes: before.indexes, empty: false },
      // The chunks of 4, 8, 16 and 32 KiB stay.
      trimmed: { bytes: 60 * 1024, indexes: 4, empty: true },
      frees: true,
      staleBefore: [
        [true, true],
        [true, true],
      ],
      staleAfter: [
        [true, true],
        [true, true],
      ],
      reusedIndex: true,
      newGeneration: true,
      texts: true,
    });
  });

  it('decodes a string of 200,000 code units in a view of its buffers', () => {
    using region = createRegionOf(shared, false);
    const text = Array.from({ length: 200_000 }, (_, index) =>
      String.fromCharCode(0x20 + (index % 0xd000)),
    ).join('');
    const fragment = writeText(new ASTWriter(region), text);
    using adopted = adoptRegion(region.id, false, regionBuffers(region));
    expect(readText(adopted, fragment.offset) === text).toBe(true);
  });

  it('is read by a holder of its buffers under the same ID', () => {
    using region = createRegionOf(shared, true);
    const writer = new ASTWriter(region);
    const fragments = Array.from({ length: 900 }, (_, index) => writeText(writer, `t${index}`));
    // A worker receives a shared buffer by reference and a plain buffer as a copy.
    const buffers = regionBuffers(region).map((buffer) => (shared ? buffer : buffer.slice(0)));
    using adopted = adoptRegion(region.id, true, buffers);
    expect({
      id: adopted.id === region.id,
      kept: adopted.kept,
      shared: adopted.shared,
      texts: fragments.every(
        (fragment, index) => readText(adopted, fragment.offset) === `t${index}`,
      ),
      hashes: fragments.every(
        (fragment) => adopted.word(fragment.offset + 2) === region.word(fragment.offset + 2),
      ),
    }).toEqual({ id: true, kept: true, shared, texts: true, hashes: true });
    const chunk = astChunkOf(fragments[0]!.offset);
    const before = adopted.generation(chunk);
    region.free(chunk);
    // A shared buffer shows the owner's generation; a copy keeps the generation it was copied with.
    expect(adopted.generation(chunk) !== before).toBe(shared);
  });
});

describe('ASTRegion', () => {
  it('refuses a reset of a kept region and of an adopted region, and a read of a chunk it does not hold', () => {
    using kept = ASTRegion.create(true);
    using run = ASTRegion.create(false);
    writeText(new ASTWriter(run), 'a');
    using adopted = adoptRegion(run.id, false, regionBuffers(run));
    expect(() => kept.reset()).toThrow(ASTKeptRegionResetError);
    expect(() => adopted.reset()).toThrow(ASTAdoptedRegionError);
    expect(() => writeText(new ASTWriter(adopted), 'b')).toThrow(ASTAdoptedRegionError);
    expect(() => run.word(AST_CHUNK_SPAN)).toThrow(UnknownASTChunkError);
  });
});

describe('ASTRegion.detached', () => {
  it('holds one fragment in one chunk sized to it, which a copy reads and a reference cannot name', () => {
    const detached = ASTRegion.detached();
    const fragment = writeText(new ASTWriter(detached), 'detached');
    using run = ASTRegion.create(false);
    const writer = new ASTWriter(run);
    const copy = writer.fragment((draft) => draft.copy(fragment), null);
    expect({
      id: detached.id,
      kept: detached.kept,
      room: detached.chunkAt(fragment.offset).room,
      indexes: detached.indexCount,
      copy: [readText(run, copy.offset), copy.hash === fragment.hash],
    }).toEqual({ id: 0, kept: true, room: 0, indexes: 1, copy: ['detached', true] });
    expect(() => writeText(new ASTWriter(detached), 'again')).toThrow(ASTDetachedRegionError);
    expect(() => writer.fragment((draft) => draft.reference(fragment), null)).toThrow(
      ASTDetachedRegionError,
    );
  });
});

describe('the disposal listeners of a region', () => {
  it('calls each listener once, after the chunks are freed, and not a listener that was removed', () => {
    const region = ASTRegion.create(true);
    writeText(new ASTWriter(region), 'a');
    const calls: string[] = [];
    const listen = (name: string) =>
      region.onDispose(() => calls.push(`${name} ${region.disposed ? region.bytes : 'live'}`));
    listen('first');
    const removed = listen('removed');
    listen('last');
    removed[Symbol.dispose]();
    removed[Symbol.dispose]();
    region[Symbol.dispose]();
    region[Symbol.dispose]();
    expect(calls).toEqual(['first 0', 'last 0']);
  });

  it('calls every listener when one throws, and throws the first error afterwards', () => {
    const region = ASTRegion.create(true);
    const calls: string[] = [];
    region.onDispose(() => {
      throw new RangeError('first');
    });
    region.onDispose(() => {
      throw new RangeError('second');
    });
    region.onDispose(() => calls.push('last'));
    expect(() => region[Symbol.dispose]()).toThrow('first');
    expect({ calls, disposed: region.disposed }).toEqual({ calls: ['last'], disposed: true });
  });

  it('refuses a listener on a disposed region', () => {
    const region = ASTRegion.create(true);
    region[Symbol.dispose]();
    expect(() => region.onDispose(() => {})).toThrow(ASTRegionDisposedError);
  });
});

describe('a view of a shared region', () => {
  it('caches no string that it decodes from a chunk the owner has freed', () => {
    using region = ASTRegion.create(true);
    const writer = new ASTWriter(region);
    const write = (texts: readonly string[]) =>
      writer.fragment((draft) => {
        const list = draft.list(texts.length);
        texts.forEach((text, index) => draft.element(list, index, draft.string(text)));
        return list;
      }, null);
    const read = (view: ASTRegion, offset: number) => {
      const list = astPayload(view.word(offset + AST_FRAGMENT_ROOT));
      return [1, 2, 3].map((at) => view.text(astPayload(view.word(list + at))));
    };
    const first = write(['alpha', 'beta', 'gamma']);
    using view = adoptRegion(region.id, true, regionBuffers(region));
    const third = astPayload(view.word(astPayload(first.root) + 3));
    region.free(astChunkOf(first.offset));
    // The free cleared the directory word, so the view decodes nothing and caches nothing.
    const stale = view.text(third);
    const second = write(['one', 'two', 'three']);
    expect({
      shared: region.shared,
      stale,
      sameChunk: astChunkOf(second.offset) === astChunkOf(first.offset),
      read: read(view, second.offset),
    }).toEqual({ shared: true, stale: '', sameChunk: true, read: ['one', 'two', 'three'] });
  });
});

describe('ASTRegion.create', () => {
  it('gives each region its own ID and shares memory where the realm can', () => {
    using first = ASTRegion.create(true);
    using second = ASTRegion.create(false);
    expect({
      distinct: first.id !== second.id,
      kept: [first.kept, second.kept],
      shared: [first.shared, second.shared],
    }).toEqual({ distinct: true, kept: [true, false], shared: [true, true] });
  });
});

describe('ASTRegion live fragments', () => {
  it('counts the fragments of a chunk, lowers the count at a drop, and does not free the emptied chunk', () => {
    using region = ASTRegion.create(true);
    const writer = new ASTWriter(region);
    const first = writeText(writer, 'first');
    const second = writeText(writer, 'second');
    const chunk = astChunkOf(first.offset);
    const generation = region.generation(chunk);
    expect({
      sameChunk: astChunkOf(second.offset) === chunk,
      written: region.live(chunk),
      firstDrop: region.drop(first),
      afterFirstDrop: region.live(chunk),
      secondDrop: region.drop(second),
      afterSecondDrop: region.live(chunk),
      freed: region.generation(chunk) !== generation,
      text: readText(region, second.offset),
    }).toEqual({
      sameChunk: true,
      written: 2,
      firstDrop: false,
      afterFirstDrop: 1,
      secondDrop: true,
      afterSecondDrop: 0,
      freed: false,
      text: 'second',
    });
    region.free(chunk);
    const third = writeText(writer, 'third');
    expect({
      freed: region.generation(chunk) !== generation,
      reused: astChunkOf(third.offset) === chunk,
      live: region.live(chunk),
    }).toEqual({ freed: true, reused: true, live: 1 });
  });

  it('counts a fragment in the chunk it was placed in', () => {
    using region = ASTRegion.create(true);
    const writer = new ASTWriter(region);
    const small = writeText(writer, 'small');
    const large = writer.fragment((draft) => draft.list(AST_CHUNK_SPAN + 10), null);
    expect({
      chunks: [astChunkOf(small.offset), astChunkOf(large.offset)],
      live: [region.live(0), region.live(1)],
      dropLarge: region.drop(large),
      liveAfter: [region.live(0), region.live(1)],
    }).toEqual({ chunks: [0, 1], live: [1, 1], dropLarge: true, liveAfter: [1, 0] });
  });
});

describe('astRegionBytes', () => {
  /** The realm's counts, which other regions of the realm are in, relative to `base`. */
  const counted = (base: { kept: number; run: number }) => ({
    kept: astRegionBytes(true) - base.kept,
    run: astRegionBytes(false) - base.run,
  });
  const now = () => ({ kept: astRegionBytes(true), run: astRegionBytes(false) });

  it('counts the buffers of created regions through growth, a reset beyond 256 KiB, and disposal', () => {
    const base = now();
    const kept = ASTRegion.create(true);
    const run = ASTRegion.create(false);
    writeText(new ASTWriter(kept), 'kept');
    const runWriter = new ASTWriter(run);
    Array.from({ length: 600 }, (_, index) => writeText(runWriter, `t${index}`));
    writeText(runWriter, 'x'.repeat(600_000));
    const grown = { counted: counted(base), bytes: { kept: kept.bytes, run: run.bytes } };
    run.reset();
    const trimmed = { counted: counted(base), bytes: run.bytes };
    kept[Symbol.dispose]();
    run[Symbol.dispose]();
    expect({ grown, trimmed, disposed: counted(base) }).toEqual({
      grown: { counted: grown.bytes, bytes: grown.bytes },
      // The chunks of 4, 8, 16 and 32 KiB stay after the reset.
      trimmed: { counted: { kept: grown.bytes.kept, run: 60 * 1024 }, bytes: 60 * 1024 },
      disposed: { kept: 0, run: 0 },
    });
  });

  it('counts neither adopted views nor detached regions', () => {
    using region = ASTRegion.create(false);
    writeText(new ASTWriter(region), 'owned');
    const base = now();
    using adopted = adoptRegion(region.id, false, regionBuffers(region));
    const detached = ASTRegion.detached();
    writeText(new ASTWriter(detached), 'detached');
    expect({
      counted: counted(base),
      adopted: adopted.bytes > 0,
      detached: detached.bytes > 0,
    }).toEqual({ counted: { kept: 0, run: 0 }, adopted: true, detached: true });
  });

  it('removes the bytes of a region that is collected without disposal', async () => {
    const base = now();
    const created = (() => {
      const region = ASTRegion.create(true);
      writeText(new ASTWriter(region), 'dropped');
      return region.bytes;
    })();
    const whileHeld = counted(base).kept;
    await collectGarbage();
    expect({
      created: created > 0,
      whileHeld: whileHeld === created,
      after: counted(base),
    }).toEqual({
      created: true,
      whileHeld: true,
      after: { kept: 0, run: 0 },
    });
  });
});
