import { ArenaReader, type SharedArenaHandle } from '@noemata/table/arena_reader.ts';

/** The per-worker resource data of a SQL pool with an arena. */
export interface SQLWorkerArenaResources {
  handle: SharedArenaHandle;
}

/**
 * A SQL worker's view of the arena: a reader for the input blocks and the
 * result block that each task message names. The worker allocates nothing.
 */
export interface SQLWorkerArenaAccess {
  reader: ArenaReader;
}

/**
 * Opens the arena described by a SQL worker's resource data, or returns `null`
 * for a pool without an arena, whose resource data is `null`.
 */
export function openSQLWorkerArena(resources: unknown): SQLWorkerArenaAccess | null {
  if (resources === null) {
    return null;
  }
  // The server's SQL resource provider (`SQLWorkerArena.resources`) creates this data.
  const { handle } = resources as SQLWorkerArenaResources;
  return { reader: new ArenaReader(handle) };
}
