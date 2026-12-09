import type { TypedArray } from '@uwdata/flechette';
import { ArrowTransportError } from './arrow_transport_error.ts';

/** Where the merged byte ranges of one source buffer land in a packed body. */
export interface PackedSpans {
  /** Merged range starts in the source buffer, ascending. */
  readonly starts: readonly number[];
  /** The body offset of each merged range. */
  readonly targets: readonly number[];
}

/** The packed copy of a source buffer's viewed bytes. */
export interface PackedBuffer {
  readonly buffer: ArrayBufferLike;
  readonly spans: PackedSpans;
}

/** The merged byte ranges of one source buffer and where each range lands in the body. */
interface BufferSpans {
  /** Flat `[start, end]` pairs of view ranges, with starts rounded down to 8 bytes; emptied by {@link ArrowBodySpans.pack}. */
  ranges: number[];
  /** After {@link ArrowBodySpans.pack}: merged range starts, ends, and body offsets. */
  starts: number[];
  ends: number[];
  targets: number[];
}

/** Returns the body offset of an added view, or 0 when the view is empty. */
export function packedViewOffset(spans: PackedSpans, view: TypedArray): number {
  if (view.byteLength === 0) {
    return 0;
  }
  const { starts, targets } = spans;
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >>> 1;
    if (starts[middle]! <= view.byteOffset) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return targets[low]! + view.byteOffset - starts[low]!;
}

/**
 * Packs the byte ranges that column views cover into one contiguous body.
 * Ranges of the same source buffer that overlap or touch are merged, and
 * every range starts at an 8-byte boundary of the body, so a view keeps its
 * alignment. Bytes of a source buffer that no view covers are not copied.
 */
export class ArrowBodySpans {
  readonly #buffers = new Map<ArrayBufferLike, BufferSpans>();
  #length = -1;

  /** Adds the bytes of `view`; an empty view adds its buffer without bytes. Call before {@link pack}. */
  add(view: TypedArray): void {
    let spans = this.#buffers.get(view.buffer);
    if (spans === undefined) {
      spans = { ranges: [], starts: [], ends: [], targets: [] };
      this.#buffers.set(view.buffer, spans);
    }
    if (view.byteLength === 0) {
      return;
    }
    spans.ranges.push(Math.floor(view.byteOffset / 8) * 8, view.byteOffset + view.byteLength);
  }

  /** Merges the added ranges and assigns their body offsets. Returns the body length. */
  pack(): number {
    let length = 0;
    for (const spans of this.#buffers.values()) {
      if (spans.ranges.length === 2) {
        // Most buffers hold one view, which needs no ordering or merging.
        length = Math.ceil(length / 8) * 8;
        spans.starts.push(spans.ranges[0]!);
        spans.ends.push(spans.ranges[1]!);
        spans.targets.push(length);
        length += spans.ranges[1]! - spans.ranges[0]!;
        spans.ranges = [];
        continue;
      }
      const order = Array.from({ length: spans.ranges.length / 2 }, (_, index) => index);
      order.sort((a, b) => spans.ranges[a * 2]! - spans.ranges[b * 2]!);
      for (const index of order) {
        const start = spans.ranges[index * 2]!;
        const end = spans.ranges[index * 2 + 1]!;
        const last = spans.ends.length - 1;
        if (last >= 0 && start <= spans.ends[last]!) {
          if (end > spans.ends[last]!) {
            length += end - spans.ends[last]!;
            spans.ends[last] = end;
          }
          continue;
        }
        length = Math.ceil(length / 8) * 8;
        spans.starts.push(start);
        spans.ends.push(end);
        spans.targets.push(length);
        length += end - start;
      }
      spans.ranges = [];
    }
    this.#length = length;
    return length;
  }

  /** The body offset of the first byte of `view`. Call after {@link pack}. */
  offset(view: TypedArray): number {
    const spans = this.#buffers.get(view.buffer);
    if (spans === undefined || this.#length < 0) {
      throw new ArrowTransportError('Arrow view was not added before packing');
    }
    return packedViewOffset(spans, view);
  }

  /**
   * Packs the added ranges into one buffer from `allocate` and returns the
   * packed copy of each added source buffer. Returns an empty map when no view
   * was added.
   */
  packInto(allocate: (bytes: number) => ArrayBufferLike): Map<ArrayBufferLike, PackedBuffer> {
    const packed = new Map<ArrayBufferLike, PackedBuffer>();
    if (this.#buffers.size === 0) {
      return packed;
    }
    const buffer = allocate(this.pack());
    this.copyTo(new Uint8Array(buffer));
    for (const [source, { starts, targets }] of this.#buffers) {
      packed.set(source, { buffer, spans: { starts, targets } });
    }
    return packed;
  }

  /** Copies every merged range to its offset in `body`. Call after {@link pack}. */
  copyTo(body: Uint8Array): void {
    for (const [buffer, { starts, ends, targets }] of this.#buffers) {
      for (let index = 0; index < starts.length; index++) {
        body.set(
          new Uint8Array(buffer, starts[index]!, ends[index]! - starts[index]!),
          targets[index],
        );
      }
    }
  }
}
