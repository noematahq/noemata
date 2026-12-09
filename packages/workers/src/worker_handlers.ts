import type { WorkerResult } from './worker_result.ts';

/** Named task handlers of a worker entry; each returns a value and the buffers to transfer. */
export type WorkerHandlers = Readonly<
  Record<string, (input: never) => WorkerResult<unknown> | Promise<WorkerResult<unknown>>>
>;

/** Named controls of a worker entry, which a `WorkerChannel` posts; each runs synchronously. */
export type WorkerControls = Readonly<Record<string, (value: never) => void>>;

/** What a worker entry serves: the tasks that the pool starts and the controls of its channel. */
export interface WorkerEntry {
  tasks: WorkerHandlers;
  controls: WorkerControls;
}

/**
 * Creates a worker's entry from its `WorkerResources.data`, or from `null`
 * when the pool kind has no resource provider. Each worker calls it once.
 */
export type WorkerEntryFactory = (resources: unknown) => WorkerEntry;
