import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { InspectorBusyError, SpawnFailedError } from '../errors.ts';

export interface SpawnedInspectable {
  child: ChildProcess;
  /**
   * Resolves to the child's PID when the child has emitted
   * "Debugger listening on ws://...". Rejects if the spawn fails
   * synchronously, the child errors before opening the inspector,
   * the child exits before opening the inspector, or the inspector
   * port is already in use.
   */
  inspectorReady: Promise<number>;
  /**
   * Resolves when the child has finished its script and is paused at
   * "Waiting for the debugger to disconnect..." — i.e. it's about to
   * exit and the inspector is still connected. This is the moment to
   * stop the profiler and close the CDP client; the child will then
   * exit cleanly. Also resolves on any abnormal exit so callers don't
   * wait forever.
   */
  exitImminent: Promise<void>;
  /** Resolves when the child exits with the (code, signal) tuple. */
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

function extendNodeOptions(existing: string | undefined, port: number): string {
  const flag = `--inspect-wait=127.0.0.1:${port}`;
  return existing ? `${existing} ${flag}` : flag;
}

/**
 * Spawn a Node.js command with `NODE_OPTIONS=--inspect-wait=<port>` so it
 * blocks before executing any JS. The returned `inspectorReady` promise
 * resolves once the child prints "Debugger listening on ws://...", at
 * which point the caller can attach via CDP and then resume execution
 * with `Runtime.runIfWaitingForDebugger`.
 *
 * The user's command may be any executable; `--inspect-wait` is set via
 * `NODE_OPTIONS`, so it applies whenever `node` is invoked transitively
 * (e.g. through `pnpm`, `npm exec`). If the caller passes its own
 * `env.NODE_OPTIONS`, it is preserved and the inspect flag is appended.
 */
export function spawnInspectable({
  command,
  cwd,
  env,
  inspectorPort,
  inheritStdio = true,
  signal,
}: {
  command: string[];
  cwd?: string;
  env?: Record<string, string>;
  inspectorPort: number;
  inheritStdio?: boolean;
  signal?: AbortSignal;
}): SpawnedInspectable {
  if (command.length === 0) {
    throw new SpawnFailedError('spawn target command is empty');
  }
  const [file, ...args] = command;

  const callerNodeOptions = env?.NODE_OPTIONS ?? process.env.NODE_OPTIONS;
  const mergedEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...env,
    NODE_OPTIONS: extendNodeOptions(callerNodeOptions, inspectorPort),
  };

  const child = spawn(file, args, {
    cwd,
    env: mergedEnv,
    stdio: inheritStdio ? ['inherit', 'inherit', 'pipe'] : ['ignore', 'pipe', 'pipe'],
  });

  let resolveExitImminent: (() => void) | undefined;
  const exitImminent = new Promise<void>((resolve) => {
    resolveExitImminent = resolve;
  });
  let inspectorOpened = false;
  let settled = false;

  const inspectorReady = new Promise<number>((resolve, reject) => {
    const stderr = child.stderr;
    if (!stderr) {
      settled = true;
      reject(new SpawnFailedError('child stderr is not captured'));
      return;
    }
    const rl = createInterface({ input: stderr });

    const settle = (result: { pid: number } | { error: Error }): void => {
      if (settled) {
        return;
      }
      settled = true;
      if ('pid' in result) {
        resolve(result.pid);
      } else {
        // Stop replaying stderr to our parent and stop listening for
        // "Waiting for the debugger to disconnect" — there is no
        // surviving caller to act on either.
        rl.removeAllListeners('line');
        rl.close();
        reject(result.error);
      }
    };

    rl.on('line', (line) => {
      if (inheritStdio) {
        process.stderr.write(`${line}\n`);
      }
      if (!inspectorOpened && line.includes('Debugger listening on ws://')) {
        inspectorOpened = true;
        const pid = child.pid;
        if (pid === undefined) {
          settle({
            error: new SpawnFailedError('child has no pid after inspector opened'),
          });
          return;
        }
        settle({ pid });
      } else if (!inspectorOpened && line.includes('address already in use')) {
        settle({ error: new InspectorBusyError(inspectorPort) });
      } else if (line.includes('Waiting for the debugger to disconnect')) {
        resolveExitImminent?.();
      }
    });
    child.once('error', (error) => {
      settle({ error: new SpawnFailedError(error.message, { cause: error }) });
      resolveExitImminent?.();
    });
    child.once('exit', (code, sig) => {
      if (!inspectorOpened) {
        settle({
          error: new SpawnFailedError(
            `child exited before inspector was ready (code=${code}, signal=${sig})`,
          ),
        });
      }
      resolveExitImminent?.();
    });
  });

  if (signal) {
    const onAbort = (): void => {
      if (child.pid !== undefined && !child.killed && child.exitCode === null) {
        try {
          child.kill('SIGTERM');
        } catch {
          // Child went away between the check and the signal — fine.
        }
      }
    };
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (code, sig) => resolve({ code, signal: sig }));
  });

  return {
    child,
    inspectorReady,
    exitImminent,
    exited,
  };
}
