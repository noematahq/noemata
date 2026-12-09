import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';

export type MonitorState = 'idle' | 'running' | 'sleeping' | 'stopping' | 'stopped' | 'crashed';

export interface MonitorOptions {
  command: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdio?: StdioOptions;
  /**
   * Backoff between restarts in ms, indexed by restart attempt.
   * The last entry is repeated for any further restarts.
   */
  sleep: number[];
  /** `-1` for unlimited. Otherwise the (N+1)-th exit emits `crash`. */
  maxRestarts: number;
  /** Time between SIGTERM and SIGKILL during {@link Monitor.stop}. */
  killTimeoutMs: number;
  /**
   * Run the child as its own process-group leader (`detached`) so the
   * whole subtree can be reaped together — including grandchildren that
   * a shell wrapper like `pnpm` spawns and does not forward signals to.
   * When set, {@link Monitor.stop} signals the process *group* (negative
   * PID), and every child exit (graceful stop, crash, or between restarts)
   * sweeps the just-exited group with a final SIGKILL so no straggler
   * grandchild is left holding a port.
   *
   * Set for every worker, attached or supervised, so a stop reaps the whole
   * subtree — `pnpm dev` does not forward signals, so its vite grandchild
   * survives a stop aimed at the direct child alone. An owner's synchronous
   * backstop must then be {@link Monitor.forceKillSync}, which signals this
   * group; killing the owner's own group no longer reaches it.
   */
  detached?: boolean;
}

/**
 * Single-child supervisor: spawns {@link MonitorOptions.command}, restarts
 * it with exponential-ish backoff when it exits, and shuts it down
 * gracefully (SIGTERM → SIGKILL) on {@link Monitor.stop}.
 *
 * Emits:
 *  - `spawn(child)` after each successful OS-level spawn
 *  - `exit(code, signal)` after each child exit (including the final one)
 *  - `stdout(chunk)` / `stderr(chunk)` when stdio is piped
 *  - `warn(error)` on spawn errors / signal failures
 *  - `crash()` once when restart attempts are exhausted
 *  - `stop()` once the SIGTERM/SIGKILL dance has settled
 */
export class Monitor extends EventEmitter {
  private readonly opts: MonitorOptions;
  private state: MonitorState = 'idle';
  private child?: ChildProcess;
  private restartCount = 0;
  private sleepTimer?: NodeJS.Timeout;
  private killTimer?: NodeJS.Timeout;
  private readonly stopResolvers: Array<() => void> = [];

  constructor(opts: MonitorOptions) {
    super();
    this.opts = opts;
  }

  getState(): MonitorState {
    return this.state;
  }

  start(): void {
    if (this.state !== 'idle') {
      return;
    }
    this.spawnOnce();
  }

  stop(): Promise<void> {
    if (this.state === 'idle' || this.state === 'stopped') {
      this.state = 'stopped';
      return Promise.resolve();
    }
    if (this.state === 'crashed') {
      this.state = 'stopped';
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.stopResolvers.push(resolve);
      if (this.state === 'stopping') {
        return;
      }
      this.state = 'stopping';

      if (this.sleepTimer) {
        clearTimeout(this.sleepTimer);
        this.sleepTimer = undefined;
      }

      if (!this.child) {
        this.finishStop();
        return;
      }

      this.signalChild('SIGTERM');

      this.killTimer = setTimeout(() => {
        this.killTimer = undefined;
        if (this.child) {
          this.signalChild('SIGKILL');
        }
      }, this.opts.killTimeoutMs);
    });
  }

  /**
   * Synchronously SIGKILL the running child (its whole process group when
   * detached). Intended as a `process.on('exit')` backstop, where only
   * synchronous work runs: it guarantees a detached worker subtree is reaped
   * even when the async {@link stop} didn't get to finish — e.g. the parent
   * `up` process exits abruptly or is raced to `process.exit` by another exit
   * handler. A no-op once the child has gone.
   */
  forceKillSync(): void {
    this.signalChild('SIGKILL');
  }

  /**
   * Deliver {@link signal} to the running child — to the whole process
   * group (negative PID) when {@link MonitorOptions.detached} is set, or
   * to the single child otherwise. ESRCH (already gone) is swallowed.
   */
  private signalChild(signal: NodeJS.Signals): void {
    const pid = this.child?.pid;
    if (pid === undefined) {
      return;
    }
    this.deliver(this.opts.detached ? -pid : pid, signal);
  }

  private deliver(target: number, signal: NodeJS.Signals): void {
    try {
      process.kill(target, signal);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') {
        this.emit('warn', err as Error);
      }
    }
  }

  private spawnOnce(): void {
    const [cmd, ...args] = this.opts.command;
    const child = spawn(cmd, args, {
      cwd: this.opts.cwd,
      env: this.opts.env,
      stdio: this.opts.stdio ?? ['ignore', 'pipe', 'pipe'],
      // Own process group so the whole subtree is reapable together. We
      // deliberately do NOT `unref()`: we keep the stdio pipes and tie
      // the child's lifetime to ours, unlike a fire-and-forget daemon.
      detached: this.opts.detached ?? false,
    });
    this.child = child;
    this.state = 'running';

    if (child.stdout) {
      child.stdout.on('data', (chunk: Buffer) => this.emit('stdout', chunk));
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk: Buffer) => this.emit('stderr', chunk));
    }

    let spawned = false;
    let exited = false;

    child.on('spawn', () => {
      spawned = true;
      this.emit('spawn', child);
    });
    child.on('error', (err) => {
      this.emit('warn', err);
      // When the OS-level spawn fails (e.g. ENOENT) Node emits `error`
      // but may not emit `exit`. Treat that as a synthetic exit so the
      // retry/crash logic runs instead of sitting idle.
      if (!spawned && !exited) {
        exited = true;
        queueMicrotask(() => this.handleExit(null, null));
      }
    });
    child.on('exit', (code, signal) => {
      if (exited) {
        return;
      }
      exited = true;
      this.handleExit(code, signal);
    });
  }

  private handleExit(code: number | null, signal: NodeJS.Signals | null): void {
    const exitedPid = this.child?.pid;
    this.child = undefined;

    // For a detached child the lead has exited, but its grandchildren (e.g.
    // `pnpm dev` → vite) can outlive it. Sweep the group with SIGKILL on
    // *every* exit — this covers the graceful stop path AND the crash /
    // restart-backoff paths, where the child is gone before any later
    // stop() could have captured it. Reaping before a restart also avoids
    // a lingering grandchild holding the port the new generation rebinds.
    if (this.opts.detached && exitedPid !== undefined) {
      this.deliver(-exitedPid, 'SIGKILL');
    }

    this.emit('exit', code, signal);

    if (this.state === 'stopping') {
      this.finishStop();
      return;
    }

    this.restartCount += 1;
    if (this.opts.maxRestarts !== -1 && this.restartCount > this.opts.maxRestarts) {
      this.state = 'crashed';
      this.emit('crash');
      return;
    }

    this.scheduleRestart();
  }

  private scheduleRestart(): void {
    const lastIdx = this.opts.sleep.length - 1;
    const idx = Math.min(Math.max(0, this.restartCount - 1), lastIdx);
    const delay = lastIdx >= 0 ? this.opts.sleep[idx] : 1000;
    this.state = 'sleeping';
    this.sleepTimer = setTimeout(() => {
      this.sleepTimer = undefined;
      if (this.state === 'sleeping') {
        this.spawnOnce();
      }
    }, delay);
  }

  private finishStop(): void {
    if (this.killTimer) {
      clearTimeout(this.killTimer);
      this.killTimer = undefined;
    }
    this.state = 'stopped';
    const resolvers = this.stopResolvers.splice(0);
    for (const r of resolvers) {
      r();
    }
    this.emit('stop');
  }
}
