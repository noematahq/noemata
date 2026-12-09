import { describe, expect, it } from 'vitest';
import {
  firstToStop,
  inStopStages,
  OWNER_STOP_TIMEOUT_MS,
  ownerShutdownWaitMs,
  ownerStopTimeoutMs,
  stagedStopMs,
  WORKER_KILL_TIMEOUT_MS,
  workerStopTimeoutMs,
} from './shutdown_timing.ts';

describe('shutdown timing', () => {
  it("derives the server's budget from its grace period and an owner's budgets from its slowest worker", () => {
    const budgets = (project: { shutdown?: { grace_period: string } }) => {
      const server = workerStopTimeoutMs('noemata', project);
      return {
        server,
        ownerWait: ownerShutdownWaitMs(server),
        ownerStop: ownerStopTimeoutMs(server),
      };
    };
    expect({
      default: budgets({}),
      long: budgets({ shutdown: { grace_period: '2m' } }),
      short: budgets({ shutdown: { grace_period: '1s' } }),
    }).toEqual({
      default: { server: 30_000, ownerWait: 35_000, ownerStop: 40_000 },
      long: { server: 130_000, ownerWait: 135_000, ownerStop: 140_000 },
      short: { server: 30_000, ownerWait: 35_000, ownerStop: 40_000 },
    });
    // Other workers keep their budget whatever the server's grace period is.
    expect(workerStopTimeoutMs('clickhouse', { shutdown: { grace_period: '2m' } })).toBe(
      WORKER_KILL_TIMEOUT_MS,
    );
    expect(OWNER_STOP_TIMEOUT_MS).toBe(40_000);
  });

  it('stops the server before ClickHouse and the collector, and sums the stage budgets', () => {
    const workers = [
      { name: 'collector', service: 'collector' as const, stopTimeoutMs: 30_000 },
      { name: 'old', service: null, stopTimeoutMs: 45_000 },
      { name: 'server', service: 'noemata' as const, stopTimeoutMs: 130_000 },
      { name: 'clickhouse', service: 'clickhouse' as const, stopTimeoutMs: 30_000 },
    ];
    expect(
      inStopStages(workers, ({ service }) => service).map((stage) => stage.map(({ name }) => name)),
    ).toEqual([['server'], ['collector', 'old', 'clickhouse']]);
    expect(stagedStopMs(workers)).toBe(175_000);
    expect(stagedStopMs(workers.filter(({ service }) => service !== 'noemata'))).toBe(45_000);
    expect(stagedStopMs([])).toBe(0);
    expect([
      firstToStop(['clickhouse', 'noemata']),
      firstToStop(['collector']),
      firstToStop(['bogus']),
    ]).toEqual(['noemata', 'collector', null]);
  });
});
