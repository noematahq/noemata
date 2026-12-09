import { describe, expect, it } from 'vitest';
import { worktreePorts } from '@noemata/workspace/worktree.ts';
import type { NoemataProcess } from '../services/process/find_processes.ts';
import {
  processesForWorktree,
  runningProcessNames,
  type ProcessScan,
  type ScannedNoemataProcess,
  type WorktreeProcesses,
} from './worktree_processes.ts';

function noemata(
  overrides: Partial<ScannedNoemataProcess> & Pick<NoemataProcess, 'kind'>,
): ScannedNoemataProcess {
  return {
    pid: 1,
    pgid: 1,
    ppid: 1,
    command: 'node',
    cwd: null,
    stopTimeoutMs: 30_000,
    ...overrides,
  };
}

describe('processesForWorktree', () => {
  it('matches the Noemata stack by cwd, including up sessions with a relative --project', () => {
    const path = '/wt/foo';
    const scan: ProcessScan = {
      listeners: [],
      noemata: [
        // `up` session: relative `--project`, but cwd is the worktree → matched.
        noemata({
          pid: 1,
          kind: 'session',
          subcommand: 'compose up',
          projectDir: 'projects/dev',
          cwd: path,
        }),
        // worker: absolute managed project dir → matched.
        noemata({ pid: 2, kind: 'worker', projectDir: `${path}/projects/dev`, cwd: path }),
        // another worktree's up session → excluded.
        noemata({
          pid: 3,
          kind: 'session',
          subcommand: 'compose up',
          projectDir: 'projects/dev',
          cwd: '/wt/other',
        }),
      ],
      commands: [],
    };
    expect(
      processesForWorktree(scan, { name: 'foo', path })
        .noemata.map((proc) => proc.pid)
        .sort(),
    ).toEqual([1, 2]);
  });

  it('matches a dev-server listener on any worktree service port (e.g. the website)', () => {
    const path = '/wt/foo';
    const { website } = worktreePorts('foo');
    const scan: ProcessScan = {
      listeners: [{ pid: 20, command: 'node', port: website, cwd: `${path}/apps/website` }],
      noemata: [],
      commands: [],
    };
    expect(processesForWorktree(scan, { name: 'foo', path }).listeners.map((l) => l.pid)).toEqual([
      20,
    ]);
  });
});

describe('runningProcessNames', () => {
  it('names listeners by port, the Noemata stack by service/kind, and command procs by tool', () => {
    const target = { name: 'foo', path: '/wt/foo' };
    const { server, storybook, website } = worktreePorts('foo');
    const procs: WorktreeProcesses = {
      listeners: [
        { pid: 10, command: 'node', port: server, cwd: null },
        { pid: 11, command: 'node', port: storybook, cwd: null },
        { pid: 15, command: 'node', port: website, cwd: null },
      ],
      noemata: [
        noemata({ pid: 12, kind: 'supervisor', service: 'clickhouse' }),
        noemata({ pid: 13, kind: 'session', subcommand: 'compose up' }),
      ],
      commands: [{ pid: 14, command: '/x/node_modules/@playwright/mcp/cli.js', cwd: null }],
    };
    expect(runningProcessNames(procs, target)).toEqual([
      'clickhouse',
      'compose up',
      'playwright',
      'server',
      'storybook',
      'website',
    ]);
  });

  it('dedupes and returns nothing for an empty bucket', () => {
    const target = { name: 'foo', path: '/wt/foo' };
    const { server } = worktreePorts('foo');
    const procs: WorktreeProcesses = {
      listeners: [
        { pid: 1, command: 'node', port: server, cwd: null },
        { pid: 2, command: 'node', port: server, cwd: null },
      ],
      noemata: [],
      commands: [],
    };
    expect(runningProcessNames(procs, target)).toEqual(['server']);
    expect(runningProcessNames({ listeners: [], noemata: [], commands: [] }, target)).toEqual([]);
  });
});
