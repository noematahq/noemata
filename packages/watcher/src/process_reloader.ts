import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Logger } from '@noemata/telemetry/logger';
import { Watcher, type WatchEvent } from './watcher.ts';
import type { WatchAddMessage } from './constants.ts';
import { FILE_INCLUDE_EVENT } from './constants.ts';

/** Quiet window the watcher coalesces changes over before one (filtered) restart. */
const RESTART_DEBOUNCE_MS = 75;

/** Time a restart waits after SIGTERM before escalating to SIGKILL. */
const SIGKILL_GRACE_MS = 1500;

/** Paths excluded from recursive watching. `.data/` is nested under project roots. */
const RELOAD_IGNORE = ['**/.build', '**/dist', '**/.claude', '**/.data'];

/** Excludes main-checkout worktrees under the watched root's `.claude/` directory. */
const RELOAD_EXCLUDE = ['.claude'];

function isWatchAddMessage(msg: unknown): msg is WatchAddMessage {
  return (
    !!msg &&
    typeof msg === 'object' &&
    'type' in msg &&
    msg.type === FILE_INCLUDE_EVENT &&
    'file' in msg &&
    typeof msg.file === 'string'
  );
}

function isAbsoluteFile(p: string): boolean {
  return !!p && path.isAbsolute(p) && !p.includes('://');
}

export interface ProcessReloaderOptions {
  /** argv passed to `node` — the target script followed by its own args/flags. */
  args: string[];
  /** Directory watched recursively for imported files. Typically the workspace root. */
  root: string;
  logger: Logger;
}

/**
 * Runs a Node child process with an ESM loader hook that reports imported
 * first-party files over IPC. Changes to those files restart the child. The
 * watcher monitors `root` recursively and filters events to imported files.
 * The child leads its own process group, so a signal to the reloader's group
 * reaches the child only through {@link stop}. The reloader signals that whole
 * group, so the child's subprocesses stop with it, and kills what is left of
 * the group once the child exits. The child kills its group when its IPC
 * channel to the reloader closes.
 */
export class ProcessReloader {
  private readonly args: string[];
  private readonly logger: Logger;
  private readonly watcher: Watcher;
  private readonly initHooksUrl: string;
  /** Absolute paths of first-party modules the running child imported. */
  private readonly graph = new Set<string>();

  private child: ChildProcess | undefined;
  /** True while the old child stops and the replacement child starts. */
  private restarting = false;

  constructor(options: ProcessReloaderOptions) {
    this.args = options.args;
    this.logger = options.logger.child('watcher');

    const here = path.dirname(fileURLToPath(import.meta.url));
    const initHooksPath = path.join(here, 'init_hooks.ts');
    const hookPath = path.join(here, 'module_hook.ts');
    this.initHooksUrl = pathToFileURL(initHooksPath).href;

    this.watcher = new Watcher(options.root, (events) => this.onBatch(events), {
      debounceMs: RESTART_DEBOUNCE_MS,
      exclude: RELOAD_EXCLUDE,
      ignore: RELOAD_IGNORE,
      logger: this.logger,
    });
    // Always watch our own hooks so edits to them restart the child quickly.
    this.include(initHooksPath);
    this.include(hookPath);
  }

  /** Add an absolute file path to the require graph. */
  private include(absolutePath: string): void {
    this.graph.add(absolutePath);
  }

  /** Restart when a batch touches a file the running child imported. */
  private async onBatch(events: WatchEvent[]): Promise<void> {
    const changed = events.filter((event) => this.graph.has(event.path));
    if (changed.length === 0) {
      return;
    }
    await this.restart(changed);
  }

  async start(): Promise<void> {
    await this.watcher.start();
    this.logger.info('Starting');
    this.spawnChild();
  }

  /** Stops watching, sends the child's group one SIGTERM and waits for the child to exit. */
  async stop(): Promise<void> {
    await this.watcher.close();
    await this.stopChild(null);
  }

  /** Sends the child's group SIGKILL. */
  kill(): void {
    const child = this.child;
    if (child && !hasExited(child)) {
      signalGroup(child, 'SIGKILL');
    }
  }

  private spawnChild(): void {
    // Preserve the parent's Node flags (e.g. type-stripping) while passing
    // through all user-provided args, with the loader hook injected.
    const nodeArgs = [...process.execArgv, '--import', this.initHooksUrl, ...this.args];
    const child = spawn(process.execPath, nodeArgs, {
      stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
      env: { ...process.env },
      detached: true,
    });
    this.child = child;

    child.on('message', (msg) => {
      if (isWatchAddMessage(msg) && isAbsoluteFile(msg.file)) {
        this.include(msg.file);
      }
    });

    child.on('exit', (code, signal) => {
      // The child's subprocesses may outlive it in its group.
      signalGroup(child, 'SIGKILL');
      const wasRestart = this.restarting;
      this.child = undefined;
      // A self-exiting child is logged. A later file change starts it again.
      if (!wasRestart) {
        this.logger.error(`child exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`);
      }
    });
  }

  /**
   * Sends the child's group SIGTERM and waits for the child to exit, sending
   * the group SIGKILL after `escalateAfterMs` unless it is `null`.
   */
  private async stopChild(escalateAfterMs: number | null): Promise<void> {
    const child = this.child;
    if (!child || hasExited(child)) {
      return;
    }
    await new Promise<void>((resolve) => {
      // `child.killed` only records that a signal was sent; exit status shows whether the child exited.
      const escalation =
        escalateAfterMs === null
          ? null
          : setTimeout(() => {
              if (!hasExited(child)) {
                signalGroup(child, 'SIGKILL');
              }
            }, escalateAfterMs);
      child.once('exit', () => {
        clearTimeout(escalation ?? undefined);
        resolve();
      });
      signalGroup(child, 'SIGTERM');
    });
  }

  private async restart(events: WatchEvent[]): Promise<void> {
    if (this.restarting) {
      return;
    }
    this.restarting = true;
    try {
      this.logger.info(`Restarting (${events.map((event) => event.relativePath).join(', ')})`);
      await this.stopChild(SIGKILL_GRACE_MS);
      this.spawnChild();
    } finally {
      this.restarting = false;
    }
  }
}

/**
 * Sends `signal` to the process group `child` leads. A process group keeps its
 * ID while any member is alive, so after `child` exits this reaches only the
 * subprocesses left in its group, or nothing.
 */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) {
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The group has no live member.
  }
}

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}
