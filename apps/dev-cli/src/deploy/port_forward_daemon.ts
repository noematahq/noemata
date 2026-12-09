import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { INTERNAL_PORT_FORWARD_COMMAND } from './port_forward_commands.ts';
import { processCommand } from './port_availability.ts';

export interface PortForwardConfig {
  clusterName: string;
  project: string;
  skip: string;
  zone: string;
}

export interface PortForwardDaemonState {
  cluster_name: string;
  phase: 'ready' | 'starting';
  pid: number;
  project: string;
  skip: string;
  started_at: string;
  token: string;
  version: 1;
  zone: string;
}

export interface PortForwardDaemonPaths {
  lockDir: string;
  logFile: string;
  stateFile: string;
}

export interface DaemonProcess {
  alive(target: number): boolean;
  command(pid: number): Promise<string | null>;
  signal(pid: number, signal: NodeJS.Signals, group: boolean): void;
  spawn(entrypoint: string, token: string, config: PortForwardConfig, logFile: string): number;
}

export interface PortForwardDaemonControllerOptions {
  entrypoint: string;
  paths?: PortForwardDaemonPaths;
  process?: DaemonProcess;
}

export type StartResult =
  { alreadyRunning: PortForwardDaemonState } | { started: PortForwardDaemonState };

const STOP_TIMEOUT_MS = 10_000;
const FORCE_KILL_TIMEOUT_MS = 2_000;
const LOCK_TIMEOUT_MS = STOP_TIMEOUT_MS + FORCE_KILL_TIMEOUT_MS + 5_000;
const READY_TIMEOUT_MS = 60_000;
const STALE_LOCK_MS = 30_000;
const POLL_INTERVAL_MS = 100;
const READY_MESSAGE = 'Forwarding from';

export class PortForwardReadiness {
  readonly ready: Promise<void>;
  private readonly output = new Map<string, string>();
  private readonly pending: Set<string>;
  private readonly reportReady: () => void;

  constructor(mappings: readonly string[]) {
    this.pending = new Set(mappings);
    const ready = Promise.withResolvers<void>();
    this.ready = ready.promise;
    this.reportReady = ready.resolve;
    if (this.pending.size === 0) {
      this.reportReady();
    }
  }

  observe(mapping: string, chunk: string): void {
    if (!this.pending.has(mapping)) {
      return;
    }
    const output = `${this.output.get(mapping) ?? ''}${chunk}`.slice(-1_024);
    this.output.set(mapping, output);
    if (!output.includes(READY_MESSAGE)) {
      return;
    }
    this.pending.delete(mapping);
    if (this.pending.size === 0) {
      this.reportReady();
    }
  }
}

function defaultPortForwardDaemonPaths(): PortForwardDaemonPaths {
  const noemataDir = join(homedir(), '.noemata');
  return {
    lockDir: join(noemataDir, 'run', 'otel-demo-port-forward.lock'),
    logFile: join(noemataDir, 'logs', 'otel-demo-port-forward.log'),
    stateFile: join(noemataDir, 'run', 'otel-demo-port-forward.json'),
  };
}

export class PortForwardDaemonController {
  readonly paths: PortForwardDaemonPaths;
  private readonly daemonProcess: DaemonProcess;
  private readonly entrypoint: string;

  constructor(options: PortForwardDaemonControllerOptions) {
    this.paths = options.paths ?? defaultPortForwardDaemonPaths();
    this.daemonProcess = options.process ?? systemDaemonProcess;
    this.entrypoint = options.entrypoint;
  }

  async status(): Promise<PortForwardDaemonState | null> {
    const state = await this.readState();
    if (!state) {
      return null;
    }
    return (await this.isRecordedProcess(state)) ? state : null;
  }

  private async isRecordedProcess(state: PortForwardDaemonState): Promise<boolean> {
    const command = await this.daemonProcess.command(state.pid);
    return (
      command?.includes(INTERNAL_PORT_FORWARD_COMMAND) === true &&
      command.includes(`--daemon-token=${state.token}`)
    );
  }

  async start(config: PortForwardConfig): Promise<StartResult> {
    const result = await this.withLock<StartResult>(async () => {
      const running = await this.status();
      if (running) {
        return { alreadyRunning: running };
      }

      await fsp.rm(this.paths.stateFile, { force: true });
      await Promise.all([
        fsp.mkdir(dirname(this.paths.stateFile), { recursive: true }),
        fsp.mkdir(dirname(this.paths.logFile), { recursive: true }),
      ]);

      const token = randomUUID();
      const pid = this.daemonProcess.spawn(this.entrypoint, token, config, this.paths.logFile);
      const state: PortForwardDaemonState = {
        version: 1,
        pid,
        token,
        phase: 'starting',
        started_at: new Date().toISOString(),
        cluster_name: config.clusterName,
        project: config.project,
        skip: config.skip,
        zone: config.zone,
      };
      await this.writeState(state);
      return { started: state };
    });

    const state = 'alreadyRunning' in result ? result.alreadyRunning : result.started;
    const ready = await this.waitUntilReady(state);
    return 'alreadyRunning' in result ? { alreadyRunning: ready } : { started: ready };
  }

  async waitUntilReady(state: PortForwardDaemonState): Promise<PortForwardDaemonState> {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const current = await this.readState();
      if (!current || current.token !== state.token || !(await this.isRecordedProcess(current))) {
        await this.removeState(state.token);
        throw new Error(
          `Port-forward supervisor exited before its tunnels were ready. Logs: ${this.paths.logFile}`,
        );
      }
      if (current.phase === 'ready') {
        return current;
      }
      await delay(POLL_INTERVAL_MS);
    }
    await this.stop();
    throw new Error(
      `Timed out waiting for port-forward tunnels to become ready. Logs: ${this.paths.logFile}`,
    );
  }

  async markReady(token: string): Promise<void> {
    await this.withLock(async () => {
      const state = await this.readState();
      if (!state || state.token !== token) {
        throw new Error('The port-forward supervisor state changed before startup completed.');
      }
      await this.writeState({ ...state, phase: 'ready' });
    });
  }

  async stop(): Promise<PortForwardDaemonState | null> {
    return this.withLock(async () => {
      const running = await this.status();
      if (!running) {
        await fsp.rm(this.paths.stateFile, { force: true });
        return null;
      }

      this.daemonProcess.signal(running.pid, 'SIGTERM', true);
      const deadline = Date.now() + STOP_TIMEOUT_MS;
      while (Date.now() < deadline) {
        if (!this.daemonProcess.alive(-running.pid)) {
          await fsp.rm(this.paths.stateFile, { force: true });
          return running;
        }
        await delay(POLL_INTERVAL_MS);
      }

      this.daemonProcess.signal(running.pid, 'SIGKILL', true);
      const killDeadline = Date.now() + FORCE_KILL_TIMEOUT_MS;
      while (Date.now() < killDeadline && this.daemonProcess.alive(-running.pid)) {
        await delay(POLL_INTERVAL_MS);
      }
      await fsp.rm(this.paths.stateFile, { force: true });
      return running;
    });
  }

  async removeState(token: string): Promise<void> {
    const state = await this.readState();
    if (state?.token === token) {
      await fsp.rm(this.paths.stateFile, { force: true });
    }
  }

  private async readState(): Promise<PortForwardDaemonState | null> {
    let raw: string;
    try {
      raw = await fsp.readFile(this.paths.stateFile, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw error;
    }

    try {
      const state = JSON.parse(raw) as Partial<PortForwardDaemonState>;
      if (
        state.version !== 1 ||
        typeof state.pid !== 'number' ||
        state.pid <= 1 ||
        (state.phase !== 'starting' && state.phase !== 'ready') ||
        typeof state.token !== 'string' ||
        typeof state.started_at !== 'string' ||
        typeof state.cluster_name !== 'string' ||
        typeof state.project !== 'string' ||
        typeof state.skip !== 'string' ||
        typeof state.zone !== 'string'
      ) {
        return null;
      }
      return state as PortForwardDaemonState;
    } catch {
      return null;
    }
  }

  private async writeState(state: PortForwardDaemonState): Promise<void> {
    const temporaryFile = `${this.paths.stateFile}.${state.token}.tmp`;
    await fsp.writeFile(temporaryFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    await fsp.rename(temporaryFile, this.paths.stateFile);
  }

  private async withLock<T>(callback: () => Promise<T>): Promise<T> {
    await fsp.mkdir(dirname(this.paths.lockDir), { recursive: true });
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    while (true) {
      try {
        await fsp.mkdir(this.paths.lockDir);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw error;
        }
        const stat = await fsp.stat(this.paths.lockDir).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
          await fsp.rm(this.paths.lockDir, { recursive: true, force: true });
          continue;
        }
        if (Date.now() >= deadline) {
          throw new Error(`Timed out waiting for port-forward lock ${this.paths.lockDir}`, {
            cause: error,
          });
        }
        await delay(POLL_INTERVAL_MS);
      }
    }

    try {
      return await callback();
    } finally {
      await fsp.rm(this.paths.lockDir, { recursive: true, force: true });
    }
  }
}

const systemDaemonProcess: DaemonProcess = {
  alive(target) {
    try {
      process.kill(target, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  },
  command: processCommand,
  signal(pid, signal, group) {
    try {
      process.kill(group ? -pid : pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
        throw error;
      }
    }
  },
  spawn(entrypoint, token, config, logFile) {
    const logFd = openSync(logFile, 'a');
    try {
      const child = spawn(
        process.execPath,
        [
          entrypoint,
          INTERNAL_PORT_FORWARD_COMMAND,
          `--daemon-token=${token}`,
          `--name=${config.clusterName}`,
          `--project=${config.project}`,
          `--zone=${config.zone}`,
          ...(config.skip ? [`--skip=${config.skip}`] : []),
        ],
        {
          detached: true,
          stdio: ['ignore', logFd, logFd],
          env: process.env,
        },
      );
      child.unref();
      if (!child.pid) {
        throw new Error('Failed to start the port-forward supervisor.');
      }
      return child.pid;
    } finally {
      closeSync(logFd);
    }
  },
};

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
