import { fork, type ChildProcess } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { ClickHouseLogLevel, createClient } from '@clickhouse/client';
import { expect, it, vi } from 'vitest';
import { FileStoreWorkingDirectory } from '@noemata/cwd/file_store';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { FileWorkflowStore } from '@noemata/workflows/server/store/file_workflow_store.ts';
import {
  workflowStoreValue,
  type WorkflowPosition,
} from '@noemata/workflows/server/store/workflow_store.ts';
import { WorkflowAdmissionConflictError } from '@noemata/workflows/server/store/workflow_store_errors.ts';
import { ClickHouseFileStoreClient } from '../fs/create_clickhouse_file_store_client.ts';
import { KeeperMapCoordinator } from './keeper_map_coordinator.ts';
import { KeeperFailoverCluster } from './testing/keeper_failover_cluster.ts';

class Worker {
  readonly child: ChildProcess;
  readonly messages: Record<string, unknown>[] = [];
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  private stderr = '';
  constructor(url: string, prefix: string, mode: string) {
    this.child = fork(
      new URL('./testing/keeper_failover_worker.ts', import.meta.url),
      [url, prefix, mode],
      { execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
    );
    this.child.stderr?.on('data', (chunk) => {
      this.stderr += chunk.toString();
    });
    this.child.on('message', (message) => {
      if (typeof message === 'object' && message !== null) {
        this.messages.push(message as Record<string, unknown>);
      }
    });
    this.exited = new Promise((resolve, reject) => {
      this.child.once('error', reject);
      this.child.once('exit', (code, signal) => resolve({ code, signal }));
    });
  }
  async message(key: string): Promise<unknown> {
    return vi.waitFor(
      () => {
        const message = this.messages.find((entry) => key in entry);
        if (message) {
          return message[key];
        }
        throw new Error(`Waiting for ${key}; exit=${this.child.exitCode}; stderr=${this.stderr}`);
      },
      { timeout: 30_000, interval: 100 },
    );
  }
  async kill(): Promise<void> {
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill('SIGKILL');
    }
    await this.exited;
  }
}

it.skipIf(process.env.NOEMATA_KEEPER_FAILOVER !== '1')(
  'consumes killed occurrences and preserves committed state across server restart and quorum loss',
  async () => {
    const cluster = new KeeperFailoverCluster();
    const workers: Worker[] = [];
    const lifetime = new AbortController();
    let client: ReturnType<typeof createClient> | null = null;
    try {
      let url = await cluster.start();
      client = createClient({
        url,
        request_timeout: 10_000,
        log: { level: ClickHouseLogLevel.OFF },
      });
      let db = client;
      const ready = () =>
        vi.waitFor(
          async () => {
            expect((await db.ping({ select: true })).success).toBe(true);
          },
          { timeout: 30_000, interval: 200 },
        );
      await ready();
      const worker = (prefix: string, mode: string) => {
        const next = new Worker(url, prefix, mode);
        workers.push(next);
        return next;
      };
      const store = (prefix: string) => {
        const coordinator = new KeeperMapCoordinator({ client: db, prefix, database: 'default' });
        return new FileWorkflowStore({
          layers: createAreaLayers({
            coordinator,
            files: new FileStoreWorkingDirectory({
              fileStore: new ClickHouseFileStoreClient({
                client: db,
                prefix,
                username: 'acceptance',
                encryption: null,
                database: 'default',
                areas: DEFAULT_FILE_STORE_AREAS,
                coordination: coordinator,
              }),
            }),
            areas: DEFAULT_FILE_STORE_AREAS,
          }),
          signal: lifetime.signal,
        });
      };
      const seed = worker('process_crash', 'seed');
      const seeded = (await seed.message('running')) as { position: WorkflowPosition; pid: number };
      expect(await seed.message('skipped')).toEqual({ executions: 0 });
      await seed.kill();
      expect(await seed.exited).toEqual({ code: null, signal: 'SIGKILL' });
      await cluster.docker('restart', cluster.server);
      await db.close();
      url = `http://${await cluster.docker('port', cluster.server, '8123/tcp')}`;
      client = createClient({
        url,
        request_timeout: 10_000,
        log: { level: ClickHouseLogLevel.OFF },
      });
      db = client;
      await ready();
      const stored = store('process_crash');
      expect(workflowStoreValue((await stored.load([seeded.position]))[0]!)).toEqual({
        state: { entries: { seed: { value: 42 } } },
        continuation: null,
        catchUpFrom: null,
      });
      const replacement = worker('process_crash', 'next');
      expect(replacement.child.pid).not.toBe(seeded.pid);
      expect(await replacement.message('skipped')).toEqual({ executions: 0 });
      expect(await replacement.message('executing')).toEqual({
        completed: 0,
        state: { entries: { seed: { value: 42 } } },
      });
      expect(await replacement.message('finished')).toMatchObject({
        position: { lastAttempted: '2026-09-10T12:10:00.000Z' },
      });
      expect(await replacement.exited).toEqual({ code: 0, signal: null });
      expect(replacement.messages.filter((message) => 'emitted' in message)).toHaveLength(1);
      const stale = (
        await stored.commit([
          {
            position: seeded.position,
            signal: lifetime.signal,
            state: { entries: { seed: { value: 'stale' } } },
            continuation: null,
            catchUpFrom: null,
          },
        ])
      )[0]!;
      expect('error' in stale && WorkflowAdmissionConflictError.is(stale.error)).toBe(true);

      const quorumSeed = worker('quorum_loss', 'seed');
      await quorumSeed.message('running');
      await quorumSeed.kill();
      await delay(1700, undefined, { signal: lifetime.signal });
      const holding = worker('quorum_loss', 'hold');
      await holding.message('running');
      const leader = await cluster.leader();
      const follower = cluster.keepers.find((name) => name !== leader);
      if (!follower) {
        throw new Error('Missing Keeper follower');
      }
      await Promise.all(
        [leader, follower].map((name) => cluster.docker('kill', '--signal=KILL', name)),
      );
      const coordinator = new KeeperMapCoordinator({
        client: db,
        prefix: 'quorum_loss',
        database: 'default',
      });
      await expect(
        coordinator.lease('quorum_probe', 'contender', { ttlMs: 1500, signal: lifetime.signal }),
      ).rejects.toThrow();
      await holding.message('lease_lost');
      expect(holding.messages.filter((message) => 'emitted' in message)).toEqual([]);
      await holding.kill();
      await cluster.docker('start', follower);
      await vi.waitFor(
        async () => {
          expect(
            await coordinator.lease('quorum_probe', 'restored', {
              ttlMs: 1500,
              signal: lifetime.signal,
            }),
          ).toHaveProperty('held');
        },
        { timeout: 30_000, interval: 200 },
      );
      const next = worker('quorum_loss', 'next');
      expect(await next.message('skipped')).toEqual({ executions: 0 });
      expect(await next.message('executing')).toEqual({
        completed: 0,
        state: { entries: { seed: { value: 42 } } },
      });
      expect(await next.message('finished')).toMatchObject({
        position: { lastAttempted: '2026-09-10T12:15:00.000Z' },
      });
      expect(await next.exited).toEqual({ code: 0, signal: null });
      expect(next.messages.filter((message) => 'emitted' in message)).toHaveLength(1);
    } finally {
      lifetime.abort();
      await Promise.all(workers.map((worker) => worker.kill()));
      await client?.close();
      await cluster.dispose();
    }
  },
  180_000,
);
