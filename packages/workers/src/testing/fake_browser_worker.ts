import type {
  BrowserWorkerControl,
  BrowserWorkerInit,
  BrowserWorkerRequest,
  BrowserWorkerResponse,
} from '../browser_worker_protocol.ts';

export class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: { data: BrowserWorkerResponse }) => void) | null = null;
  onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  /** Init messages, which arrive before any request. */
  inits: BrowserWorkerInit[] = [];
  requests: BrowserWorkerRequest[] = [];
  /** Task IDs and control names of the posted messages, in message order. */
  posted: (number | string)[] = [];
  /** The number of each posted control, in message order. */
  controls: number[] = [];

  readonly filename: string;
  constructor(filename: string) {
    this.filename = filename;
    FakeWorker.instances.push(this);
  }
  postMessage(
    message: BrowserWorkerRequest | BrowserWorkerInit | BrowserWorkerControl,
    transfer: ArrayBuffer[] = [],
  ) {
    if ('resources' in message) {
      this.inits.push(structuredClone(message));
    } else if ('control' in message) {
      structuredClone(message, { transfer });
      this.posted.push(message.control);
      this.controls.push(message.id);
    } else {
      this.requests.push(structuredClone(message, { transfer }));
      this.posted.push(message.id);
    }
  }
  terminate() {
    this.terminated = true;
  }
  respond(response: BrowserWorkerResponse) {
    this.onmessage?.({ data: response });
  }
  ready() {
    this.respond({ ready: true });
  }
  finish() {
    const request = this.requests.at(-1)!;
    this.respond({
      id: request.id,
      result: request.value,
      timing: { startedAt: performance.timeOrigin + performance.now(), runMs: 0 },
    });
  }
}
