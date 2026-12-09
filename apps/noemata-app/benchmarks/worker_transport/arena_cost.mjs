/* eslint-disable no-console -- Benchmark output is the machine-readable result. */
import { BuddyAllocator } from '@noemata/table/buddy_allocator.ts';
import { SharedArena } from '@noemata/table/shared_arena.ts';

/**
 * Measures `SharedArena` allocation cost, utilization, and touched bytes.
 * Run with `node arena_cost.mjs [cost|utilization|touched]`; without a mode it
 * runs all three. Table sizes follow a log-uniform 64 B to 4 MiB distribution.
 *
 * `cost` times per task: allocating and freeing a block in a `BuddyAllocator`;
 * allocating and releasing a table block; the same with a task lease from
 * `retain`; and creating a same-sized `SharedArrayBuffer`.
 * `utilization` replaces randomly selected live tables with new tables. It
 * maintains each target live-set size under a 256 MiB arena budget. Requests
 * that do not fit use ordinary memory.
 * `touched` does the same in one 64 MiB segment with 512-byte minimum blocks
 * for one million releases and prints the arena's `touchedBytes`.
 * `BENCH_SEED` sets the seed of the size and release sequence.
 */
const SEED = Number(process.env.BENCH_SEED ?? 12_345);
let seed = SEED;
const random = () => (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31;
const size = () => Math.round(64 * 2 ** (random() * 16));
const MIB = 2 ** 20;
const mib = (/** @type {number} */ bytes) => Number((bytes / MIB).toFixed(1));

function cost() {
  seed = SEED;
  const sizes = Array.from({ length: 4096 }, size);
  const measure = (/** @type {() => void} */ step, tasks = 200_000) => {
    for (let index = 0; index < 20_000; index++) {
      step();
    }
    const before = process.threadCpuUsage();
    for (let index = 0; index < tasks; index++) {
      step();
    }
    const used = process.threadCpuUsage(before);
    return Number(((used.user + used.system) / tasks).toFixed(3));
  };
  let index = 0;
  const allocator = new BuddyAllocator(64 * MIB, 512);
  // Keep 64 blocks live while allocations split and merge free blocks.
  const offsets = Array.from({ length: 64 }, () => allocator.allocate(size()));
  const allocatorUs = measure(() => {
    const offset = allocator.allocate(sizes[index++ & 4095]);
    const slot = index & 63;
    if (offsets[slot] >= 0) {
      allocator.free(offsets[slot]);
    }
    offsets[slot] = offset;
  }, 2_000_000);
  const arena = new SharedArena({
    budgetBytes: 256 * MIB,
    segmentBytes: 64 * MIB,
    minBlockBytes: 512,
    outsideBytes: () => 0,
  });
  const live = Array.from({ length: 64 }, () => arena.allocate(size()));
  const allocateUs = measure(() => {
    const lease = arena.allocate(sizes[index++ & 4095]);
    const slot = index & 63;
    live[slot]?.release();
    live[slot] = lease;
  });
  const arenaTask = () => {
    const lease = arena.allocate(sizes[index++ & 4095]);
    const read = lease?.retain();
    read?.release();
    const slot = index & 63;
    live[slot]?.release();
    live[slot] = lease;
  };
  const arenaUs = measure(arenaTask);
  live.forEach((lease) => lease?.release());
  const sabLive = Array.from({ length: 64 }, () => new SharedArrayBuffer(size()));
  const sabTask = () => {
    sabLive[index & 63] = new SharedArrayBuffer(sizes[index++ & 4095]);
  };
  const sabUs = measure(sabTask);
  return {
    allocator_alloc_free_us: allocatorUs,
    arena_alloc_release_us: allocateUs,
    arena_alloc_retain_release_us: arenaUs,
    shared_array_buffer_us: sabUs,
  };
}

/**
 * Keeps `targetBytes` of requested bytes live in `arena` by allocating new
 * tables and releasing randomly selected ones, for `releases` releases.
 * @param {SharedArena} arena @param {number} targetBytes @param {number} releases
 */
function churn(arena, targetBytes, releases) {
  /** @type {{ lease: import('@noemata/table/shared_arena.ts').ArenaLease | null, bytes: number }[]} */
  const live = [];
  let liveBytes = 0;
  let fallbacks = 0;
  let fallbackBytes = 0;
  let requestedBytes = 0;
  let requests = 0;
  let utilizationSum = 0;
  let samples = 0;
  for (let released = 0; released < releases;) {
    if (liveBytes >= targetBytes && live.length > 0) {
      const [removed] = live.splice(Math.floor(random() * live.length), 1);
      removed.lease?.release();
      liveBytes -= removed.bytes;
      released++;
      continue;
    }
    const bytes = size();
    requests++;
    requestedBytes += bytes;
    const lease = arena.allocate(bytes);
    // Count tables that use ordinary memory toward the live-set target.
    if (lease === null) {
      fallbacks++;
      fallbackBytes += bytes;
    }
    live.push({ lease, bytes });
    liveBytes += bytes;
    if (released > releases / 10) {
      const stats = arena.stats();
      utilizationSum += stats.requestedBytes / stats.allocatedBytes;
      samples++;
    }
  }
  const stats = arena.stats();
  return {
    target_live_mib: targetBytes / MIB,
    mean_requested_over_allocated: Number((utilizationSum / samples).toFixed(3)),
    peak_allocated_mib: mib(stats.peakAllocatedBytes),
    touched_mib: mib(stats.touchedBytes),
    fallback_share_of_requests: Number((fallbacks / requests).toFixed(4)),
    fallback_share_of_bytes: Number((fallbackBytes / requestedBytes).toFixed(4)),
    largest_free_mib_at_end: Number((stats.largestFreeBytes / MIB).toFixed(2)),
  };
}

function utilization() {
  seed = SEED;
  for (const target of [64, 128, 192, 224]) {
    for (const minBlock of [256, 512]) {
      const arena = new SharedArena({
        budgetBytes: 256 * MIB,
        segmentBytes: 64 * MIB,
        minBlockBytes: minBlock,
        outsideBytes: () => 0,
      });
      console.log(
        JSON.stringify({
          mode: 'utilization',
          min_block_bytes: minBlock,
          ...churn(arena, target * MIB, 100_000),
        }),
      );
    }
  }
}

function touched() {
  for (const target of [8, 4]) {
    seed = SEED;
    const arena = new SharedArena({
      budgetBytes: 64 * MIB,
      segmentBytes: 64 * MIB,
      minBlockBytes: 512,
      outsideBytes: () => 0,
    });
    console.log(JSON.stringify({ mode: 'touched', ...churn(arena, target * MIB, 1_000_000) }));
  }
}

const mode = process.argv[2];
if (mode === undefined || mode === 'cost') {
  console.log(JSON.stringify({ mode: 'cost', ...cost() }));
}
if (mode === undefined || mode === 'utilization') {
  utilization();
}
if (mode === undefined || mode === 'touched') {
  touched();
}
