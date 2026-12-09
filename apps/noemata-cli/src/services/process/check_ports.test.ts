import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { getProjectPaths } from '../../project/project_paths.ts';
import { resolveServerBinding, type ServerBinding } from '../noemata/server_binding.ts';
import { pidFile } from '../service_kind.ts';
import { getServicePorts, isPortAvailable, preflightServicePorts } from './check_ports.ts';
import { writePidFile } from './pid_helpers.ts';

const HOST = '127.0.0.1';

const logger = {
  debug: vi.fn(),
  warn: vi.fn(),
  child: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  info: vi.fn(),
  trace: vi.fn(),
  isLogLevelEnabled: vi.fn(),
} satisfies Logger;

const servers: net.Server[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
  await Promise.all(dirs.splice(0).map((d) => fsp.rm(d, { recursive: true, force: true })));
});

/**
 * A locally-managed ClickHouse project bound to literal ports on 127.0.0.1.
 * The project is `fs.remote`, so its ClickHouse runs Keeper, and the preflight
 * probes the Keeper ports too. They are pinned to free ones: left unset they would
 * resolve to `default + worktree offset`, and the preflight probing whatever
 * happens to live there on this machine would make these tests flaky.
 */
function clickhouseProject(dir: string, ports: [number, number, number, number, number]): Project {
  const [httpPort, nativePort, keeperPort, keeperRaftPort, prometheusPort] = ports;
  return {
    name: 'test',
    dir,
    config: {
      db: {
        clickhouse: {
          binary: {
            http_port: httpPort,
            native_port: nativePort,
            keeper_port: keeperPort,
            keeper_raft_port: keeperRaftPort,
            prometheus_port: prometheusPort,
          },
        },
      },
      fs: { remote: {} },
    },
    local: {},
    worktreeName: null,
  };
}

/** A throwaway project dir with its `.data/run` directory created. */
async function tempProjectDir(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-ports-'));
  dirs.push(dir);
  return dir;
}

/** Bind {@link host}:{@link port} and keep it occupied until teardown. */
async function occupy(host: string, port: number): Promise<void> {
  const server = net.createServer();
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
}

/** Bind an ephemeral port, then release it — returns a port that was just free. */
async function freePort(host: string): Promise<number> {
  const server = net.createServer();
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => resolve((server.address() as net.AddressInfo).port));
  });
  await new Promise<void>((r) => server.close(() => r()));
  return port;
}

describe('preflightServicePorts', () => {
  it('classifies a service whose ports are all bindable as `free`', async () => {
    const dir = await tempProjectDir();
    const [httpPort, nativePort, keeperPort, keeperRaftPort, prometheusPort] = await Promise.all([
      freePort(HOST),
      freePort(HOST),
      freePort(HOST),
      freePort(HOST),
      freePort(HOST),
    ]);
    const project = clickhouseProject(dir, [
      httpPort,
      nativePort,
      keeperPort,
      keeperRaftPort,
      prometheusPort,
    ]);

    const states = await preflightServicePorts(
      ['clickhouse'],
      project,
      getProjectPaths(project),
      null,
    );

    expect(states).toEqual([{ service: 'clickhouse', state: 'free' }]);
  });

  it('classifies a service with a bound, unowned port as `conflict`', async () => {
    const dir = await tempProjectDir();
    const [httpPort, nativePort, keeperPort, keeperRaftPort, prometheusPort] = await Promise.all([
      freePort(HOST),
      freePort(HOST),
      freePort(HOST),
      freePort(HOST),
      freePort(HOST),
    ]);
    await occupy(HOST, httpPort);
    const project = clickhouseProject(dir, [
      httpPort,
      nativePort,
      keeperPort,
      keeperRaftPort,
      prometheusPort,
    ]);

    const states = await preflightServicePorts(
      ['clickhouse'],
      project,
      getProjectPaths(project),
      null,
    );

    expect(states).toEqual([
      {
        service: 'clickhouse',
        state: 'conflict',
        conflicts: [{ port: httpPort, host: HOST, label: 'HTTP', shiftable: true }],
      },
    ]);
  });

  it('treats a port we own (live PID file) as `already-running`, not a conflict', async () => {
    const dir = await tempProjectDir();
    const [httpPort, nativePort, keeperPort, keeperRaftPort, prometheusPort] = await Promise.all([
      freePort(HOST),
      freePort(HOST),
      freePort(HOST),
      freePort(HOST),
      freePort(HOST),
    ]);
    // Hold the port AND record this project as its owner: ownership wins,
    // so the bound port is reported as already-running rather than a conflict.
    await occupy(HOST, httpPort);
    const project = clickhouseProject(dir, [
      httpPort,
      nativePort,
      keeperPort,
      keeperRaftPort,
      prometheusPort,
    ]);
    const paths = getProjectPaths(project);
    await fsp.mkdir(paths.runDir, { recursive: true });
    await writePidFile(pidFile(paths, 'clickhouse'), {
      service: 'clickhouse',
      pid: process.pid,
      startedAt: new Date().toISOString(),
      stopTimeoutMs: 30_000,
    });

    const states = await preflightServicePorts(['clickhouse'], project, paths, null);

    expect(states).toEqual([{ service: 'clickhouse', state: 'already-running', pid: process.pid }]);
  });

  it('treats an address that does not exist on this host as available', async () => {
    // An IPv4-only host (a container on an IPv4-only Kubernetes cluster, say)
    // answers EADDRNOTAVAIL for every `::1` bind. Nothing can be listening on an
    // address the machine doesn't have, so this is not a port conflict — reading
    // it as one aborts startup with a bogus "ports are already in use".
    // 203.0.113.0/24 is TEST-NET-3: never assigned to a local interface.
    await expect(isPortAvailable(await freePort(HOST), '203.0.113.1')).resolves.toBe(true);
  });

  it('reports a bound port as unavailable', async () => {
    const port = await freePort(HOST);
    await occupy(HOST, port);

    await expect(isPortAvailable(port, HOST)).resolves.toBe(false);
  });

  it('preserves input order and classifies each service independently', async () => {
    const dir = await tempProjectDir();
    const [httpPort, nativePort, keeperPort, keeperRaftPort, prometheusPort] = await Promise.all([
      freePort(HOST),
      freePort(HOST),
      freePort(HOST),
      freePort(HOST),
      freePort(HOST),
    ]);
    await occupy(HOST, httpPort);
    // This project manages no UI server (`server` is null), so `noemata`
    // contributes no ports → free.
    const project = clickhouseProject(dir, [
      httpPort,
      nativePort,
      keeperPort,
      keeperRaftPort,
      prometheusPort,
    ]);

    const states = await preflightServicePorts(
      ['noemata', 'clickhouse'],
      project,
      getProjectPaths(project),
      null,
    );

    expect(states.map((s) => [s.service, s.state])).toEqual([
      ['noemata', 'free'],
      ['clickhouse', 'conflict'],
    ]);
  });
});

describe('getServicePorts', () => {
  const project: Project = {
    name: 'test',
    dir: '/tmp/does-not-matter',
    config: { app: { local: { port: 3210 } } },
    local: {},
    worktreeName: null,
  };

  it('probes the address the UI server resolved, not the one in noemata.json', () => {
    // `app.local.port` says 3210; the merged server config says 4000 on a
    // non-default hostname. Probing 3210 would block startup on a port the
    // server would never bind.
    const server: ServerBinding = {
      port: 4000,
      hostname: '127.0.0.1',
      scheme: 'http',
      portFromProject: false,
    };

    expect(getServicePorts('noemata', project, server)).toEqual([
      { port: 4000, host: '127.0.0.1', label: 'HTTP', shiftable: false },
    ]);
  });

  it('marks the server port shiftable only while noemata.json decides it', () => {
    const server: ServerBinding = {
      port: 3210,
      hostname: 'localhost',
      scheme: 'http',
      portFromProject: true,
    };

    expect(getServicePorts('noemata', project, server)).toEqual([
      { port: 3210, host: 'localhost', label: 'HTTP', shiftable: true },
    ]);
  });

  it('probes the Keeper ports of the managed ClickHouse only for fs.remote', () => {
    const project = (fs: Project['config']['fs']): Project => ({
      name: 'test',
      dir: '/project',
      config: {
        db: {
          clickhouse: {
            binary: {
              http_port: 8500,
              native_port: 9500,
              prometheus_port: 9663,
              keeper_port: 9581,
              keeper_raft_port: 9650,
            },
          },
        },
        fs,
      },
      local: {},
      worktreeName: null,
    });
    const labels = (fs: Project['config']['fs']) =>
      getServicePorts('clickhouse', project(fs), null).map(({ port, label }) => [label, port]);

    expect(labels({ local: {} })).toEqual([
      ['HTTP', 8500],
      ['native', 9500],
      ['Prometheus', 9663],
    ]);
    expect(labels({ remote: {} })).toEqual([
      ['HTTP', 8500],
      ['native', 9500],
      ['Prometheus', 9663],
      ['Keeper', 9581],
      ['Keeper Raft', 9650],
    ]);
  });

  it('claims no ports for a UI server this project does not manage', () => {
    expect(getServicePorts('noemata', project, null)).toEqual([]);
  });
});

describe('preflightServicePorts with a resolved server binding', () => {
  beforeEach(() => {
    // An ambient `NOEMATA_API_SERVER_*` would move the very port this asserts on.
    for (const name of Object.keys(process.env)) {
      if (name.startsWith('NOEMATA_API')) {
        vi.stubEnv(name, undefined);
      }
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('follows NOEMATA_API_SERVER_PORT off a contended port instead of blocking on it', async () => {
    const dir = await tempProjectDir();
    const [taken, free] = await Promise.all([freePort(HOST), freePort(HOST)]);
    // Somebody else holds the port `noemata.json` names.
    await occupy(HOST, taken);
    const project: Project = {
      name: 'test',
      dir,
      config: { app: { local: { port: taken } } },
      local: {},
      worktreeName: null,
    };
    const paths = getProjectPaths(project);
    // Pin the bind address so the probe doesn't depend on how this host
    // resolves `localhost`; the server binds `api.server.hostname` verbatim.
    vi.stubEnv('NOEMATA_API_SERVER_HOSTNAME', HOST);

    const probe = async (): Promise<string> => {
      const server = await resolveServerBinding({
        project,
        paths,
        dev: false,
        env: process.env,
        logger,
      });
      const [state] = await preflightServicePorts(['noemata'], project, paths, server);
      return state.state;
    };

    // Without an override the server really does want the held port.
    await expect(probe()).resolves.toBe('conflict');

    // With one it binds elsewhere, so there is nothing to abort startup over.
    vi.stubEnv('NOEMATA_API_SERVER_PORT', String(free));
    await expect(probe()).resolves.toBe('free');
  });
});
