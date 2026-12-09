import { expect, it } from 'vitest';
import { BuddyAllocator } from './buddy_allocator.ts';
import { SharedArenaError } from './shared_arena_errors.ts';

it('splits blocks, returns unused tails to the free blocks and merges buddies on free', () => {
  const allocator = new BuddyAllocator(4096, 512);
  const a = allocator.allocate(100);
  const b = allocator.allocate(600);
  const c = allocator.allocate(512);
  expect({
    a,
    b,
    c,
    allocated: allocator.allocatedBytes,
    largest: allocator.largestFreeBytes,
  }).toEqual({
    a: 0,
    b: 1024,
    c: 512,
    allocated: 2048,
    largest: 2048,
  });
  allocator.free(a);
  allocator.free(c);
  expect(allocator.largestFreeBytes).toBe(2048);
  allocator.free(b);
  expect({ allocated: allocator.allocatedBytes, largest: allocator.largestFreeBytes }).toEqual({
    allocated: 0,
    largest: 4096,
  });
});

it('returns -1 when no block is large enough and rejects a double free', () => {
  const allocator = new BuddyAllocator(2048, 512);
  expect(allocator.allocate(4096)).toBe(-1);
  const offset = allocator.allocate(2048);
  expect(allocator.allocate(1)).toBe(-1);
  allocator.free(offset);
  expect(() => allocator.free(offset)).toThrow(SharedArenaError);
  expect(() => allocator.free(100)).toThrow(SharedArenaError);
});

/** A seeded pseudo-random number generator in `[0, 1)`. */
function randomFrom(seed: number): () => number {
  return () => (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31;
}

it('hands out the lowest-addressed free block of an order', () => {
  const allocator = new BuddyAllocator(4096, 512);
  const offsets = Array.from({ length: 4 }, () => allocator.allocate(512));
  allocator.free(offsets[0]!);
  allocator.free(offsets[2]!);
  expect({
    offsets,
    first: allocator.allocate(512),
    second: allocator.allocate(512),
    third: allocator.allocate(512),
  }).toEqual({ offsets: [0, 512, 1024, 1536], first: 0, second: 1024, third: 2048 });
});

it('prefers the smallest fitting order to a lower-addressed block of a larger order', () => {
  const allocator = new BuddyAllocator(4096, 512);
  const offsets = Array.from({ length: 8 }, () => allocator.allocate(512));
  // Blocks 2 and 3 merge into one free 1024-byte block below the free 512-byte block 5.
  allocator.free(offsets[2]!);
  allocator.free(offsets[3]!);
  allocator.free(offsets[5]!);
  expect({ small: allocator.allocate(512), large: allocator.allocate(1024) }).toEqual({
    small: 2560,
    large: 1024,
  });
});

it('returns to one free block after random allocation and release', () => {
  const allocator = new BuddyAllocator(1 << 20, 256);
  const random = randomFrom(7);
  const live: number[] = [];
  for (let step = 0; step < 5000; step++) {
    if (live.length > 0 && random() < 0.5) {
      allocator.free(live.splice(Math.floor(random() * live.length), 1)[0]!);
    } else {
      const offset = allocator.allocate(1 + Math.floor(random() ** 3 * 65_536));
      if (offset >= 0) {
        live.push(offset);
      }
    }
  }
  live.forEach((offset) => allocator.free(offset));
  expect(allocator.largestFreeBytes).toBe(1 << 20);
});

it.each([1, 2, 3, 4, 5])('never hands out overlapping blocks (seed %i)', (seed) => {
  const minBlock = 64;
  const allocator = new BuddyAllocator(1 << 16, minBlock);
  const random = randomFrom(seed);
  /** The live allocation that covers each minimum block, or -1. */
  const owners = new Int32Array((1 << 16) / minBlock).fill(-1);
  const live = new Map<number, number>();
  let allocated = 0;
  let touched = 0;
  const violations: string[] = [];
  for (let step = 0; step < 4000; step++) {
    if (live.size > 0 && random() < 0.45) {
      const offsets = [...live.keys()];
      const offset = offsets[Math.floor(random() * offsets.length)]!;
      const blocks = live.get(offset)!;
      live.delete(offset);
      owners.fill(-1, offset / minBlock, offset / minBlock + blocks);
      expect(allocator.free(offset)).toBe(blocks * minBlock);
      allocated -= blocks * minBlock;
      continue;
    }
    const bytes = 1 + Math.floor(random() ** 4 * (1 << 15));
    const offset = allocator.allocate(bytes);
    if (offset < 0) {
      continue;
    }
    const blocks = Math.ceil(bytes / minBlock);
    const first = offset / minBlock;
    if (!Number.isInteger(first) || first + blocks > owners.length) {
      violations.push(`step ${step}: ${bytes} bytes at ${offset} lie outside the range`);
    }
    for (let block = first; block < first + blocks; block++) {
      if (owners[block] !== -1) {
        violations.push(`step ${step}: ${offset} overlaps the allocation at ${owners[block]}`);
        break;
      }
    }
    owners.fill(offset, first, first + blocks);
    live.set(offset, blocks);
    allocated += blocks * minBlock;
    touched = Math.max(touched, offset + blocks * minBlock);
  }
  expect({
    violations,
    allocated: allocator.allocatedBytes,
    touched: allocator.touchedBytes,
  }).toEqual({ violations: [], allocated, touched });
  live.forEach((_, offset) => allocator.free(offset));
  expect({ allocated: allocator.allocatedBytes, largest: allocator.largestFreeBytes }).toEqual({
    allocated: 0,
    largest: 1 << 16,
  });
});
