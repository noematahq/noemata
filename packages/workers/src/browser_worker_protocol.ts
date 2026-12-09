import { epochNow } from './worker_task_timing.ts';
import type { WorkerControls, WorkerEntry, WorkerEntryFactory } from './worker_handlers.ts';
import type { WorkerRequest, WorkerResponse } from './worker_protocol_types.ts';

/**
 * The first message to a worker whose pool kind has a resource provider,
 * carrying `WorkerResources.data`. Workers of other kinds receive no such
 * message.
 */
export interface BrowserWorkerInit {
  resources: unknown;
}

/** A control of the slot's `WorkerChannel`, which the worker runs in message order. */
export interface BrowserWorkerControl {
  control: string;
  value: unknown;
  /** The number of the control among the controls posted to the worker. */
  id: number;
}

export type BrowserWorkerRequest = WorkerRequest;
/** A worker answers a control only when it throws, and then serves no further message. */
export type BrowserWorkerResponse = WorkerResponse | { controlError: unknown; control: number };

type BrowserWorkerMessage = BrowserWorkerRequest | BrowserWorkerControl;

/**
 * Install once in a dedicated worker entry; task code is shared with Node. An
 * entry factory runs once, when the first message arrives: with the data of a
 * `BrowserWorkerInit` message, or with `null` when the first message is a task
 * or a control. A throw from the factory is reported as the worker's error
 * event.
 */
export function serveBrowserWorker(entry: WorkerEntry | WorkerEntryFactory): void {
  const scope = self as typeof globalThis & {
    postMessage(value: BrowserWorkerResponse, transfer: ArrayBuffer[]): void;
    // The first listener reads the optional init message; the request listener replaces it.
    onmessage:
      | ((event: { data: BrowserWorkerMessage | BrowserWorkerInit }) => void)
      | ((event: { data: BrowserWorkerMessage }) => void)
      | null;
  };
  const create = typeof entry === 'function' ? entry : () => entry;
  const initialize = (event: { data: BrowserWorkerMessage | BrowserWorkerInit }) => {
    const message = event.data;
    if ('resources' in message) {
      scope.onmessage = serve(scope, create(message.resources));
    } else {
      const onMessage = serve(scope, create(null));
      scope.onmessage = onMessage;
      onMessage({ data: message });
    }
  };
  scope.onmessage = initialize;
  scope.postMessage({ ready: true }, []);
}

/**
 * Returns the message listener that serves tasks and controls in message
 * order. A message waits until the task before it has posted its response.
 */
function serve(
  scope: { postMessage(value: BrowserWorkerResponse, transfer: ArrayBuffer[]): void },
  entry: WorkerEntry,
): (event: { data: BrowserWorkerMessage }) => void {
  let served: Promise<void> = Promise.resolve();
  let failed = false;
  return (event) => {
    const message = event.data;
    served = served.then(async () => {
      if (failed) {
        return;
      }
      if ('control' in message) {
        failed = !runControl(scope, entry.controls, message);
      } else {
        await runTask(scope, entry, message);
      }
    });
  };
}

/** Runs a control and returns whether it completed without a throw. */
function runControl(
  scope: { postMessage(value: BrowserWorkerResponse, transfer: ArrayBuffer[]): void },
  controls: WorkerControls,
  { control: name, value, id }: BrowserWorkerControl,
): boolean {
  try {
    const control = Object.hasOwn(controls, name) ? controls[name] : undefined;
    if (control === undefined) {
      throw new Error(`Unknown worker control: ${name}`);
    }
    control(value as never);
    return true;
  } catch (controlError) {
    try {
      scope.postMessage({ controlError, control: id }, []);
    } catch {
      scope.postMessage({ controlError: new Error(String(controlError)), control: id }, []);
    }
    return false;
  }
}

async function runTask(
  scope: { postMessage(value: BrowserWorkerResponse, transfer: ArrayBuffer[]): void },
  entry: WorkerEntry,
  { id, name, value }: BrowserWorkerRequest,
): Promise<void> {
  try {
    const handler = entry.tasks[name];
    if (handler === undefined) {
      throw new Error(`Unknown worker handler: ${name}`);
    }
    const startedAt = epochNow();
    const started = performance.now();
    const result = await handler(value as never);
    const timing = { startedAt, runMs: performance.now() - started };
    scope.postMessage({ id, result: result.value, timing }, result.transferList);
  } catch (error) {
    // Error cloning preserves name, message, stack and cause without serializing records as JSON.
    try {
      scope.postMessage({ id, error }, []);
    } catch {
      scope.postMessage({ id, error: new Error(String(error)) }, []);
    }
  }
}
