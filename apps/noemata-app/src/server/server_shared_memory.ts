import type { SharedMemoryConfig } from '@noemata/app-config/config/app/shared_memory_config.ts';
import { SQLWorkerArena } from '@noemata/frames/shared/db/sql_worker_arena.ts';
import { sqlArenaOutsideBytes } from '@noemata/frames/shared/db/sql_arena_outside_bytes.ts';
import { SharedArena } from '@noemata/table/shared_arena.ts';
import { SharedArenaError } from '@noemata/table/shared_arena_errors.ts';
import { isBlockSize } from '@noemata/table/buddy_allocator.ts';
import { canShareArrowBuffers } from '@noemata/table/arrow_transport_storage.ts';
import { resolveWorkerKind } from '@noemata/workers/resolve_worker_kind.ts';
import type { WorkerPoolConfig } from '@noemata/workers/worker_pool_types.ts';

/** Default `shared_memory` sizes in MiB. */
export const SHARED_MEMORY_DEFAULTS = { budget_mb: 64 } as const;

/**
 * Allocation granularity of the server arena. Allocator metadata costs about
 * 8.3 bytes per block of budget (0.52 MiB for 64 MiB), and a table wastes less
 * than one block.
 */
export const SHARED_MEMORY_MIN_BLOCK_BYTES = 1024;

const MIB = 1024 * 1024;

/**
 * The arena of the server's SQL pool, or `null` when `shared_memory.enabled`
 * is `false`, the `sql` kind of `pools` is disabled, or the process cannot
 * share memory. One segment holds the whole budget, so a single table can use
 * all of it. The budget also covers the AST region buffers and the encoded
 * bound plans of the process (`sqlArenaOutsideBytes`), so the arena's blocks
 * take what those leave. Throws {@link SharedArenaError} for a budget that is
 * not a power of two.
 */
export function createServerSQLArena(
  config: SharedMemoryConfig,
  pools: WorkerPoolConfig,
): SQLWorkerArena | null {
  if (
    config.enabled === false ||
    !resolveWorkerKind(pools, 'sql', 'workers.server').options.enabled ||
    !canShareArrowBuffers()
  ) {
    return null;
  }
  const budgetMB = config.budget_mb ?? SHARED_MEMORY_DEFAULTS.budget_mb;
  // The config schema bounds the budget to 1..1024.
  if (!isBlockSize(budgetMB)) {
    throw new SharedArenaError(
      `shared_memory.budget_mb must be a power of two from 1 to 1024, got ${budgetMB}`,
    );
  }
  return new SQLWorkerArena(
    new SharedArena({
      budgetBytes: budgetMB * MIB,
      segmentBytes: budgetMB * MIB,
      minBlockBytes: SHARED_MEMORY_MIN_BLOCK_BYTES,
      outsideBytes: sqlArenaOutsideBytes,
    }),
  );
}
