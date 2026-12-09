import fsp from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type DaemonProcess,
  type PortForwardConfig,
  PortForwardDaemonController,
  type PortForwardDaemonPaths,
  PortForwardReadiness,
} from './port_forward_daemon.ts';

class FakeDaemonProcess implements DaemonProcess {
  readonly commands = new Map<number, string>();
  readonly entrypoints: string[] = [];
  readonly signals: Array<{ group: boolean; pid: number; signal: NodeJS.Signals }> = [];
  spawnCount = 0;

  alive(target: number): boolean {
    return this.commands.has(Math.abs(target));
  }

  async command(pid: number): Promise<string | null> {
    return this.commands.get(pid) ?? null;
  }

  signal(pid: number, signal: NodeJS.Signals, group: boolean): void {
    this.signals.push({ group, pid, signal });
    this.commands.delete(pid);
  }

  spawn(entrypoint: string, token: string): number {
    this.spawnCount += 1;
    this.entrypoints.push(entrypoint);
    const pid = 10_000 + this.spawnCount;
    this.commands.set(pid, `node deploy.ts __port-forward-daemon --daemon-token=${token}`);
    return pid;
  }
}

const config: PortForwardConfig = {
  clusterName: 'noemata-otel-demo',
  project: 'example-project',
  skip: 'frontend-proxy',
  zone: 'europe-west4-a',
};

describe('PortForwardDaemonController', () => {
  let root: string;
  let paths: PortForwardDaemonPaths;
  let daemonProcess: FakeDaemonProcess;
  let controller: PortForwardDaemonController;

  beforeEach(async () => {
    root = await fsp.mkdtemp(join(tmpdir(), 'noemata-port-forward-'));
    paths = {
      lockDir: join(root, 'run', 'port-forward.lock'),
      logFile: join(root, 'logs', 'port-forward.log'),
      stateFile: join(root, 'run', 'port-forward.json'),
    };
    daemonProcess = new FakeDaemonProcess();
    controller = new PortForwardDaemonController({
      entrypoint: '/repo/apps/dev-cli/src/deploy/deploy_otel_demo_gcp.ts',
      paths,
      process: daemonProcess,
    });
  });

  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });

  async function readState(
    matches: (state: { phase: 'ready' | 'starting'; pid: number; token: string }) => boolean = () =>
      true,
  ) {
    while (true) {
      try {
        const state = JSON.parse(await fsp.readFile(paths.stateFile, 'utf8')) as {
          phase: 'ready' | 'starting';
          pid: number;
          token: string;
        };
        if (matches(state)) {
          return state;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  }

  async function startReady() {
    const starting = controller.start(config);
    const state = await readState();
    await controller.markReady(state.token);
    return starting;
  }

  it('starts once when concurrent callers request the same forward', async () => {
    const starts = [controller.start(config), controller.start(config)];
    const state = await readState();
    await controller.markReady(state.token);
    const results = await Promise.all(starts);

    expect(daemonProcess.spawnCount).toBe(1);
    expect(daemonProcess.entrypoints).toEqual([
      '/repo/apps/dev-cli/src/deploy/deploy_otel_demo_gcp.ts',
    ]);
    expect(
      results.map((result) => ('alreadyRunning' in result ? 'existing' : 'started')).sort(),
    ).toEqual(['existing', 'started']);
    expect(JSON.parse(await fsp.readFile(paths.stateFile, 'utf8'))).toMatchObject({
      version: 1,
      pid: 10_001,
      phase: 'ready',
      cluster_name: 'noemata-otel-demo',
      project: 'example-project',
      skip: 'frontend-proxy',
      zone: 'europe-west4-a',
    });
  });

  it('does not report startup before the tunnels are ready', async () => {
    let completed = false;
    const starting = controller.start(config).then((result) => {
      completed = true;
      return result;
    });
    const state = await readState();

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect({ completed, phase: state.phase }).toEqual({ completed: false, phase: 'starting' });

    await controller.markReady(state.token);
    await expect(starting).resolves.toMatchObject({ started: { phase: 'ready' } });
  });

  it('replaces stale state with a new daemon', async () => {
    const first = await startReady();
    const firstState = 'started' in first ? first.started : first.alreadyRunning;
    daemonProcess.commands.delete(firstState.pid);

    const secondStart = controller.start(config);
    const secondState = await readState((state) => state.pid !== firstState.pid);
    await controller.markReady(secondState.token);
    const second = await secondStart;

    expect(second).toMatchObject({ started: { pid: 10_002 } });
    expect(daemonProcess.spawnCount).toBe(2);
  });

  it('stops the recorded daemon and removes its state', async () => {
    const started = await startReady();
    const startedState = 'started' in started ? started.started : started.alreadyRunning;

    await expect(controller.stop()).resolves.toMatchObject({ pid: startedState.pid });
    await expect(fsp.readFile(paths.stateFile, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(daemonProcess.signals).toEqual([
      { group: true, pid: startedState.pid, signal: 'SIGTERM' },
    ]);
  });

  it('reports success when no daemon is running', async () => {
    await expect(controller.stop()).resolves.toBeNull();
    expect(daemonProcess.signals).toEqual([]);
  });

  it('does not recognize another process that reused the recorded PID', async () => {
    const started = await startReady();
    const startedState = 'started' in started ? started.started : started.alreadyRunning;
    daemonProcess.commands.set(startedState.pid, 'node unrelated-script.js');

    await expect(controller.status()).resolves.toBeNull();
    await expect(controller.stop()).resolves.toBeNull();
    expect(daemonProcess.signals).toEqual([]);
  });

  it('rejects startup when the supervisor exits before becoming ready', async () => {
    const starting = controller.start(config);
    const state = await readState();
    daemonProcess.commands.delete(state.pid);

    await expect(starting).rejects.toThrow(
      `Port-forward supervisor exited before its tunnels were ready. Logs: ${paths.logFile}`,
    );
    await expect(fsp.readFile(paths.stateFile, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('PortForwardReadiness', () => {
  it('waits for every mapping and detects a message split across chunks', async () => {
    const readiness = new PortForwardReadiness(['clickhouse:8123', 'clickhouse:9000']);
    let completed = false;
    void readiness.ready.then(() => {
      completed = true;
    });

    readiness.observe('clickhouse:8123', 'Forwar');
    readiness.observe('clickhouse:8123', 'ding from 127.0.0.1:8123');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(completed).toBe(false);

    readiness.observe('clickhouse:9000', 'Forwarding from 127.0.0.1:9000');
    await readiness.ready;
    expect(completed).toBe(true);
  });
});
