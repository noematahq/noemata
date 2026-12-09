import type { WorkerChannel } from '@noemata/workers/worker_channel.ts';
import type { WorkerTaskRegistry } from '@noemata/workers/worker_pool_types.ts';

/** A task or a control that the pool sent to a worker, in the order the worker receives them. */
export interface RecordedSend {
  /** The name of the task or the control. */
  readonly name: string;
  /** The value of a control; `null` for a task. */
  readonly value: unknown;
}

/**
 * A registry over `pool` that records each control a task's dispatch posts
 * and, after the controls of its dispatch, each task that a dispatch sends.
 * A control posted later on the same worker, such as a disposal, is
 * recorded when it is posted. A task without a dispatch is not recorded.
 */
export function recordingRegistry(pool: WorkerTaskRegistry): {
  registry: WorkerTaskRegistry;
  sent: RecordedSend[];
} {
  const sent: RecordedSend[] = [];
  // The sender keys what a worker holds by its channel, so each worker keeps one recording channel.
  const channels = new WeakMap<WorkerChannel, WorkerChannel>();
  const recording = (worker: WorkerChannel): WorkerChannel => {
    let channel = channels.get(worker);
    if (channel === undefined) {
      channel = {
        signal: worker.signal,
        post: (name, value, transferList) => {
          sent.push({ name, value });
          worker.post(name, value, transferList);
        },
      };
      channels.set(worker, channel);
    }
    return channel;
  };
  const registry: WorkerTaskRegistry = {
    register: (kind, definition) => {
      const { dispatch } = definition;
      return pool.register(kind, {
        ...definition,
        dispatch:
          dispatch === null
            ? null
            : (input, worker) => {
                dispatch(input, recording(worker));
                sent.push({ name: definition.name, value: null });
              },
      });
    },
  };
  return { registry, sent };
}
