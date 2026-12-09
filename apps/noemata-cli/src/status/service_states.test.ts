import { describe, expect, it } from 'vitest';
import type { ServiceStatus } from '../services/process/pid_helpers.ts';
import { toServiceState } from './service_states.ts';

const worker = {
  service: 'clickhouse',
  pid: 10,
  startedAt: '2026-11-06T10:00:00.000Z',
  stopTimeoutMs: 30_000,
} as const;
const supervisor = { ...worker, pid: 9, detached: true };

const missing: ServiceStatus = { running: false };
const alive = (data: typeof worker | typeof supervisor): ServiceStatus => ({ running: true, data });
const dead = (data: typeof worker | typeof supervisor): ServiceStatus => ({ running: false, data });

describe('toServiceState', () => {
  it('derives each state from the worker and supervisor PID files', () => {
    const cases = {
      running: toServiceState('clickhouse', true, alive(worker), alive(supervisor)),
      runningWithoutSupervisor: toServiceState('clickhouse', true, alive(worker), dead(supervisor)),
      stale: toServiceState('clickhouse', true, dead(worker), missing),
      starting: toServiceState('clickhouse', true, missing, alive(supervisor)),
      stopped: toServiceState('clickhouse', true, missing, dead(supervisor)),
      unmanaged: toServiceState('clickhouse', false, missing, missing),
      runningUnmanaged: toServiceState('clickhouse', false, alive(worker), missing),
    };

    const recordedWorker = { pid: 10, started_at: '2026-11-06T10:00:00.000Z' };
    const recordedSupervisor = { pid: 9, started_at: '2026-11-06T10:00:00.000Z' };
    expect(cases).toEqual({
      running: {
        service: 'clickhouse',
        state: 'running',
        worker: recordedWorker,
        supervisor: recordedSupervisor,
      },
      runningWithoutSupervisor: {
        service: 'clickhouse',
        state: 'running',
        worker: recordedWorker,
        supervisor: null,
      },
      stale: { service: 'clickhouse', state: 'stale', worker: recordedWorker, supervisor: null },
      starting: { service: 'clickhouse', state: 'starting', supervisor: recordedSupervisor },
      stopped: { service: 'clickhouse', state: 'stopped' },
      unmanaged: { service: 'clickhouse', state: 'unmanaged' },
      runningUnmanaged: {
        service: 'clickhouse',
        state: 'running',
        worker: recordedWorker,
        supervisor: null,
      },
    });
  });
});
