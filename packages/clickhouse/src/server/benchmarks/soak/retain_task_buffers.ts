import { registerSourceInsertions } from './source_insertions.ts';

// Loaded with `--import` in the benchmark process and each SQL worker. Keeps
// the buffers a SQL task builds until garbage collection, for comparison with
// their release at the end of the task.
registerSourceInsertions([
  {
    path: 'packages/table/src/table_buffer_scope.ts',
    anchor: "export const CAN_DETACH = typeof ArrayBuffer.prototype.transfer === 'function';",
    replacement: 'export const CAN_DETACH = false;',
  },
]);
