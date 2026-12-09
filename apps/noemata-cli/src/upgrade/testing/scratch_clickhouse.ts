import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { open, mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { withDeadline } from '@noemata/std/abort.ts';
import { writeClickHouseConfig } from '../../services/clickhouse/write_config.ts';
import { getProjectPaths } from '../../project/project_paths.ts';

/** Starts a private server with embedded Keeper and storage confined to a caller-owned scratch directory. */
export async function scratchClickHouse(binary: string, directory: string, signal: AbortSignal) {
  await mkdir(directory, { recursive: true });
  const reservations = await Promise.all(
    Array.from({ length: 5 }, async () => {
      const server = createServer();
      server.listen(0, '127.0.0.1');
      await once(server, 'listening', { signal });
      const address = server.address();
      if (address === null || typeof address === 'string') {
        throw new Error('Missing scratch server port');
      }
      return { server, port: address.port };
    }),
  );
  const [http, native, prometheus, keeper, raft] = reservations.map(({ port }) => port);
  const config = {
    clickhouse: {
      binary: {
        http_port: http!,
        native_port: native!,
        prometheus_port: prometheus!,
        keeper_port: keeper!,
        keeper_raft_port: raft!,
        max_memory_gb: 2,
      },
    },
  };
  const paths = getProjectPaths({
    name: 'scratch',
    dir: directory,
    config: { db: config },
    local: {},
    worktreeName: null,
  });
  try {
    // The scratch instance binds the reserved ports, which `'auto'` never selects.
    await writeClickHouseConfig(paths, config, { keeper: true, portOffset: 0 });
  } finally {
    await Promise.all(
      reservations.map(
        ({ server }) =>
          new Promise<void>((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
          }),
      ),
    );
  }
  const logPath = path.join(directory, 'server.log');
  const log = await open(logPath, 'w');
  const child = spawn(binary, ['server', `--config-file=${paths.clickhouse.configFile}`], {
    cwd: directory,
    env: {
      ...process.env,
      NOEMATA_INSTANCE_IDENTITY_PASSWORD: '',
      // Own the server process directly so close waits for its storage writers.
      CLICKHOUSE_WATCHDOG_ENABLE: '0',
    },
    stdio: ['ignore', log.fd, log.fd],
  });
  let spawnError: Error | null = null;
  child.once('error', (error) => {
    spawnError = error;
  });
  const exited = new Promise<void>((resolve) => {
    child.once('close', () => resolve());
  });
  const stop = () => {
    child.kill('SIGTERM');
  };
  signal.addEventListener('abort', stop, { once: true });
  const close = async () => {
    signal.removeEventListener('abort', stop);
    stop();
    const force = globalThis.setTimeout(() => {
      child.kill('SIGKILL');
    }, 10_000);
    force.unref();
    try {
      await exited;
    } finally {
      clearTimeout(force);
      await log.close();
    }
  };
  const url = `http://127.0.0.1:${http}`;
  try {
    for (let attempt = 0; attempt < 300; attempt++) {
      signal.throwIfAborted();
      if (spawnError !== null) {
        throw spawnError;
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`Scratch ClickHouse exited: ${await readFile(logPath, 'utf8')}`);
      }
      if (
        await withDeadline(signal, 1000, (pingSignal) =>
          fetch(`${url}/ping`, { signal: pingSignal }),
        ).then(
          (r) => r.ok,
          () => false,
        )
      ) {
        return {
          url,
          async [Symbol.asyncDispose]() {
            await close();
          },
        };
      }
      await setTimeout(100, undefined, { signal });
    }
    throw new Error(`Scratch ClickHouse did not start; see ${logPath}`);
  } catch (error) {
    await close();
    throw error;
  }
}
