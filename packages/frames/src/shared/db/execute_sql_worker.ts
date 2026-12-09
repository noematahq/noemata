import type { Table } from '@noemata/table/table.ts';
import type { ArenaReference } from '@noemata/table/arena_reader.ts';
import { arenaInputBlock } from '@noemata/table/arrow_transport_types.ts';
import { TableBufferScope } from '@noemata/table/table_buffer_scope.ts';
import { WorkerPoolError } from '@noemata/workers/worker_pool_error.ts';
import type { WorkerResult } from '@noemata/workers/worker_result.ts';
import {
  encodeCopiedSQLResult,
  encodeSQLArenaResult,
  encodeSQLRefusal,
  encodeSQLResult,
  SQLWireReader,
} from './sql_worker_codec.ts';
import type { SQLWorkerMessage, SQLWorkerOutput } from './sql_worker_types.ts';
import type { SQLWorkerArenaAccess } from './sql_worker_arena_resources.ts';
import type { SQLWorkerPrograms } from './sql_worker_programs.ts';
import { isInMemoryRefusal, type InMemoryRunResult } from './in_memory_statement_program.ts';

/**
 * Runs a plan its builder bound, in the shared wire contract, without
 * importing either platform's worker runtime. `programs` holds the worker's
 * bound-plan cache. `arena` is `null` for a pool without an arena. With an
 * arena, input tables read their blocks in place, and the result is copied
 * into the result block that the task names when it fits. After the result
 * is encoded, every input block's generation is checked; a block freed during
 * the task fails the task with `ArenaStaleReadError`.
 *
 * The task runs in a `TableBufferScope`. When `ArrayBuffer.prototype.transfer`
 * is available, the buffers of the arrays the task allocated and the unshared
 * buffers of tables constructed during the task are detached before it
 * returns. The encoded output has independent storage.
 */
export function executeSQLWorker(
  input: SQLWorkerMessage,
  programs: SQLWorkerPrograms,
  arena: SQLWorkerArenaAccess | null,
): WorkerResult<SQLWorkerOutput> {
  const buffers = new TableBufferScope();
  try {
    return executeTask(input, programs, arena);
  } finally {
    buffers[Symbol.dispose]();
  }
}

function executeTask(
  input: SQLWorkerMessage,
  programs: SQLWorkerPrograms,
  arena: SQLWorkerArenaAccess | null,
): WorkerResult<SQLWorkerOutput> {
  const reader = new SQLWireReader(input);
  const plan = reader.boundPlan();
  const parameters = reader.parameters();
  const result = reader.resultBlock();
  const { tables, blocks } = readSQLTaskTables(reader, arena);
  return encodeSQLTaskResult(programs.bound(plan).run(tables, parameters), arena, blocks, result);
}

/**
 * Reads the input tables that end a task, by name, and the arena block of
 * each table that an arena holds. A table in a block reads the block in
 * place.
 */
export function readSQLTaskTables(
  reader: SQLWireReader,
  arena: SQLWorkerArenaAccess | null,
): { tables: Map<string, Table>; blocks: ArenaReference[] } {
  const blocks: ArenaReference[] = [];
  const tables = new Map<string, Table>();
  for (let index = 0; !reader.done; index++) {
    const name = reader.name();
    const packet = reader.inputArena();
    if (packet === null) {
      tables.set(name, reader.inputPacketTable(index));
      continue;
    }
    if (arena === null) {
      throw new WorkerPoolError('SQL worker received an arena table without an arena');
    }
    const block = arenaInputBlock(packet);
    blocks.push(block);
    tables.set(name, reader.inputArenaTable(packet, arena.reader.bytes(block), index));
  }
  return { tables, blocks };
}

/**
 * Encodes the result of a task whose input tables read `blocks`: a refusal,
 * or the table in the task's result block `result` or in a packet. After the
 * table is encoded, the generation of every input block is checked. The main
 * thread owns `result`, which stays allocated until the worker can no longer
 * write into it, so a failed task frees nothing here.
 */
export function encodeSQLTaskResult(
  table: InMemoryRunResult,
  arena: SQLWorkerArenaAccess | null,
  blocks: readonly ArenaReference[],
  result: ArenaReference | null,
): WorkerResult<SQLWorkerOutput> {
  if (isInMemoryRefusal(table)) {
    return { value: encodeSQLRefusal(table.refused), transferList: [] };
  }
  if (arena === null) {
    return encodeSQLResult(table);
  }
  const output = encodeArenaResult(table, arena, result);
  for (const block of blocks) {
    arena.reader.validate(block);
  }
  return output;
}

/**
 * Copies `table` into the result block `result` when it fits, or into a
 * packet with its own storage. A `no_block` or `overflow` packet carries the
 * bytes that the table needs in the arena, which the main thread records in
 * the size of the task's acquisition. A `no_block` packet of a table whose
 * batches are not aligned carries 0.
 */
function encodeArenaResult(
  table: Table,
  arena: SQLWorkerArenaAccess,
  result: ArenaReference | null,
): WorkerResult<SQLWorkerOutput> {
  let needed = 0;
  const packet = table.toArenaPacket((bytes) => {
    if (result === null || bytes > result.length) {
      needed = bytes;
      return null;
    }
    const reference = { ...result, length: bytes };
    return { reference, bytes: arena.reader.bytes(reference) };
  });
  if (result === null) {
    return encodeCopiedSQLResult(table, 'no_block', needed);
  }
  if (packet === 'unaligned') {
    return encodeCopiedSQLResult(table, 'unaligned', null);
  }
  if (packet === null) {
    return encodeCopiedSQLResult(table, 'overflow', needed);
  }
  return { value: encodeSQLArenaResult(table, packet), transferList: [] };
}
