import { describe, expect, it } from 'vitest';
import {
  classifyNoemataProcesses,
  parseManagedWorkers,
  parseProcessRows,
  reapableWorkerGroups,
  type NoemataProcess,
} from './find_processes.ts';

const NODE = '/usr/local/bin/node';
const ENTRY = '/Users/x/dev/noemata/apps/noemata-cli/src/main.ts';

/** Compact a process list to the fields under test, for readable diffs. */
function summarize(procs: NoemataProcess[]): Array<Record<string, unknown>> {
  return procs.map((p) => ({
    pid: p.pid,
    pgid: p.pgid,
    ppid: p.ppid,
    kind: p.kind,
    ...(p.subcommand ? { subcommand: p.subcommand } : {}),
    ...(p.service ? { service: p.service } : {}),
    ...(p.projectDir ? { projectDir: p.projectDir } : {}),
  }));
}

describe('parseProcessRows', () => {
  it('parses pid/pgid/ppid/command columns', () => {
    const rows = parseProcessRows(
      `  54321 54321   100 ${NODE} ${ENTRY} __supervise clickhouse --project /wt/foo\n`,
    );
    expect(rows).toEqual([
      {
        pid: 54321,
        pgid: 54321,
        ppid: 100,
        command: `${NODE} ${ENTRY} __supervise clickhouse --project /wt/foo`,
      },
    ]);
  });

  it('skips empty and malformed lines', () => {
    expect(parseProcessRows('')).toEqual([]);
    expect(parseProcessRows('not a process row\n\n')).toEqual([]);
  });
});

describe('parseManagedWorkers', () => {
  it('keeps only PIDs carrying the marker, mapped to their project dir', () => {
    const out = parseManagedWorkers(
      [
        `100 ${NODE} ${ENTRY} compose up PATH=/usr/bin`, // a session — no marker
        `200 pnpm dev NOEMATA_MANAGED=1 NOEMATA_MANAGED_PROJECT=/wt/foo PATH=/usr/bin`,
        `300 vite NOEMATA_MANAGED_PROJECT=/wt/foo NOEMATA_MANAGED=1`, // order-independent
        `400 collector NOEMATA_MANAGED=1`, // marker without a project
      ].join('\n'),
    );
    expect(Object.fromEntries([...out].sort((a, b) => a[0] - b[0]))).toEqual({
      200: { projectDir: '/wt/foo', service: null, stopTimeoutMs: 30_000 },
      300: { projectDir: '/wt/foo', service: null, stopTimeoutMs: 30_000 },
      400: { projectDir: undefined, service: null, stopTimeoutMs: 30_000 },
    });
  });

  it("reads a worker's service and stop budget from its marker, defaulting the budget", () => {
    const out = parseManagedWorkers(
      [
        `200 node NOEMATA_MANAGED=1 NOEMATA_MANAGED_SERVICE=noemata NOEMATA_MANAGED_STOP_TIMEOUT_MS=130000 PATH=/usr/bin`,
        `300 node NOEMATA_MANAGED=1 NOEMATA_MANAGED_SERVICE=bogus NOEMATA_MANAGED_STOP_TIMEOUT_MS=soon`,
      ].join('\n'),
    );
    expect(Object.fromEntries(out)).toEqual({
      200: { projectDir: undefined, service: 'noemata', stopTimeoutMs: 130_000 },
      300: { projectDir: undefined, service: null, stopTimeoutMs: 30_000 },
    });
  });

  it('does not match the marker as a substring of NOEMATA_MANAGED_PROJECT', () => {
    expect(parseManagedWorkers(`500 x NOEMATA_MANAGED_PROJECT=/p\n`).size).toBe(0);
  });
});

describe('classifyNoemataProcesses', () => {
  it('classifies supervisors and sessions by argv token — token wins over a marker', () => {
    const rows = parseProcessRows(
      [
        `10 10 1 ${NODE} ${ENTRY} __supervise collector --project /wt/bar`,
        `20 20 1 ${NODE} ${ENTRY} compose up --project=/wt/foo --edit`,
        `30 30 1 ${NODE} ${ENTRY}`, // bare default → up
        `40 40 1 ${NODE} ${ENTRY} __supervise noemata`, // no project
        // `server` is deliberately not a sweepable session: whatever supervises
        // it (a container runtime, systemd) is what should stop it, so `kill`
        // must not see it even though it is long-lived.
        `50 50 1 ${NODE} ${ENTRY} server --project /wt/baz`,
      ].join('\n'),
    );
    // pid 10 also appears as "managed" (its own marker leaks into env);
    // the entry token must still win so it's a supervisor, not a worker.
    const out = classifyNoemataProcesses(
      rows,
      new Map([[10, { projectDir: '/wt/bar', service: null, stopTimeoutMs: 30_000 }]]),
    );
    expect(summarize(out)).toEqual([
      {
        pid: 10,
        pgid: 10,
        ppid: 1,
        kind: 'supervisor',
        service: 'collector',
        projectDir: '/wt/bar',
      },
      {
        pid: 20,
        pgid: 20,
        ppid: 1,
        kind: 'session',
        subcommand: 'compose up',
        projectDir: '/wt/foo',
      },
      { pid: 30, pgid: 30, ppid: 1, kind: 'session', subcommand: 'compose up' },
      { pid: 40, pgid: 40, ppid: 1, kind: 'supervisor', service: 'noemata' },
    ]);
  });

  it('classifies marked non-token rows as workers, carrying pgid/ppid', () => {
    const rows = parseProcessRows(
      [
        `200 200 1 pnpm dev`, // orphaned leader (reparented to launchd)
        `300 200 200 vite`, // grandchild in pgid 200
        `500 500 999 some-binary`, // marked, still owned by live pid 999
      ].join('\n'),
    );
    const managed = new Map([
      [200, { projectDir: '/wt/foo', service: null, stopTimeoutMs: 30_000 }],
      [300, { projectDir: '/wt/foo', service: null, stopTimeoutMs: 30_000 }],
      [500, { service: null, stopTimeoutMs: 30_000 }],
    ]);
    expect(summarize(classifyNoemataProcesses(rows, managed))).toEqual([
      { pid: 200, pgid: 200, ppid: 1, kind: 'worker', projectDir: '/wt/foo' },
      { pid: 300, pgid: 200, ppid: 200, kind: 'worker', projectDir: '/wt/foo' },
      { pid: 500, pgid: 500, ppid: 999, kind: 'worker' },
    ]);
  });

  it("derives an owner's stop budget from its workers' stop stages", () => {
    const rows = parseProcessRows(
      [
        `10 10 1 ${NODE} ${ENTRY} __supervise noemata --project /wt/foo`,
        `11 11 10 node server.ts`,
        `20 20 1 ${NODE} ${ENTRY} compose up --project /wt/bar`,
        `21 21 20 clickhouse server`,
        `22 22 20 node server.ts`,
        `23 23 20 otelcol`,
        `30 30 1 ${NODE} ${ENTRY} __supervise collector --project /wt/baz`,
      ].join('\n'),
    );
    const managed = new Map([
      [11, { service: 'noemata' as const, stopTimeoutMs: 70_000 }],
      [21, { service: 'clickhouse' as const, stopTimeoutMs: 30_000 }],
      [22, { service: 'noemata' as const, stopTimeoutMs: 40_000 }],
      [23, { service: 'collector' as const, stopTimeoutMs: 30_000 }],
    ]);
    const budgets = classifyNoemataProcesses(rows, managed).map((p) => [p.pid, p.stopTimeoutMs]);
    // An owner stops the server, then ClickHouse and the collector, so its
    // budget sums the slowest worker of each stage, plus two 5 s cleanup
    // margins. An owner without a live worker gets the budget for a 30 s worker.
    expect(Object.fromEntries(budgets)).toEqual({
      10: 80_000,
      11: 70_000,
      20: 80_000,
      21: 30_000,
      22: 40_000,
      23: 30_000,
      30: 40_000,
    });
  });

  it('ignores unknown services, other subcommands, and unrelated/unmarked rows', () => {
    const rows = parseProcessRows(
      [
        `1 1 0 /sbin/launchd`,
        `4 4 1 ${NODE} ${ENTRY} __supervise bogus --project /x`,
        `7 7 1 ${NODE} ${ENTRY} compose status`,
        `11 11 1 ${NODE} ${ENTRY} compose stop`,
        `12 12 1 ${NODE} ${ENTRY} compose kill --all`,
        `13 13 1 ${NODE} ${ENTRY} compose --help`,
        `14 14 1 ${NODE} ${ENTRY} compose`,
        `15 15 1 ${NODE} ${ENTRY} up`,
        `9 9 1 /usr/bin/some-daemon`, // unrelated and unmarked
      ].join('\n'),
    );
    expect(classifyNoemataProcesses(rows, new Map())).toEqual([]);
  });
});

describe('reapableWorkerGroups', () => {
  const worker = (pid: number, pgid: number, ppid: number): NoemataProcess => ({
    pid,
    pgid,
    ppid,
    kind: 'worker',
    stopTimeoutMs: 30_000,
    command: `worker-${pid}`,
  });

  it('reaps an orphaned group once, by its leader (dedup grandchildren by pgid)', () => {
    const workers = [worker(200, 200, 1), worker(300, 200, 200)]; // leader + grandchild
    const out = reapableWorkerGroups(workers, new Set(), new Set());
    expect(summarize(out)).toEqual([{ pid: 200, pgid: 200, ppid: 1, kind: 'worker' }]);
  });

  it('preserves a group whose leader is owned by a surviving session', () => {
    const workers = [worker(200, 200, 50), worker(300, 200, 200)]; // leader owned by live up 50
    expect(reapableWorkerGroups(workers, new Set([50]), new Set())).toEqual([]);
  });

  it('reaps a group owned by an in-scope (to-be-stopped) session', () => {
    const workers = [worker(200, 200, 50)]; // owned by up 50, but 50 is being stopped
    const out = reapableWorkerGroups(workers, new Set(), new Set([50]));
    expect(out.map((p) => p.pid)).toEqual([200]);
  });

  it('drops a group already covered by an in-scope supervisor (shared pgid)', () => {
    // A detached-supervisor worker shares the supervisor's group, so its
    // pgid is the supervisor pid; stopping the supervisor reaps it.
    const workers = [worker(80, 70, 70)]; // pgid 70 == supervisor pid 70
    expect(reapableWorkerGroups(workers, new Set(), new Set([70]))).toEqual([]);
  });

  it('reaps a leaderless group (leader already exited)', () => {
    const workers = [worker(300, 200, 1)]; // only a grandchild remains; no pid===pgid
    expect(reapableWorkerGroups(workers, new Set([200]), new Set()).map((p) => p.pid)).toEqual([
      300,
    ]);
  });
});
