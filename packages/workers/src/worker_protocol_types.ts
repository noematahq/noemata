import type { WorkerTaskTiming } from './worker_task_timing.ts';

export interface WorkerRequest {
  id: number;
  name: string;
  value: unknown;
}

export type WorkerResponse =
  | { ready: true }
  | { id: number; result: unknown; timing: WorkerTaskTiming }
  | { id: number; error: unknown };
