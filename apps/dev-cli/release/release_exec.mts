import { execFileSync, spawnSync } from 'node:child_process';
import { ReleaseError } from './release_errors.mts';

/**
 * Returns the inherited environment without `GIT_*` variables, then adds `env`.
 * Git hooks can set `GIT_DIR` to the repository that started the script; child
 * git commands may need to operate on another repository.
 */
function childEnvironment(env: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
    ...env,
  };
}

export interface ExecOptions {
  cwd: string;
  /** Variables added to the inherited environment. */
  env?: NodeJS.ProcessEnv;
}

/** Runs a command and returns trimmed stdout while sending stderr to the terminal. */
export function capture(command: string, args: readonly string[], options: ExecOptions): string {
  return execFileSync(command, args, {
    cwd: options.cwd,
    env: childEnvironment(options.env),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

/**
 * Runs a command without writing to the terminal.
 *
 * @throws {ReleaseError} with the command's output when it exits with a non-zero code.
 */
export function runQuietly(command: string, args: readonly string[], options: ExecOptions): void {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: childEnvironment(options.env),
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new ReleaseError(
      `\`${[command, ...args].join(' ')}\` failed in ${options.cwd}:\n${result.stdout}${result.stderr}`.trimEnd(),
    );
  }
}

/** Returns whether a command exits successfully, discarding its output. */
export function succeeds(command: string, args: readonly string[], options: ExecOptions): boolean {
  try {
    execFileSync(command, args, {
      cwd: options.cwd,
      env: childEnvironment(options.env),
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs a command attached to the terminal so the operator can see its output
 * and answer prompts.
 *
 * @throws {ReleaseError} when the command exits with a non-zero code.
 */
export function run(command: string, args: readonly string[], options: ExecOptions): void {
  process.stdout.write(`\n$ ${[command, ...args].join(' ')}\n`);
  try {
    execFileSync(command, args, {
      cwd: options.cwd,
      env: childEnvironment(options.env),
      stdio: 'inherit',
    });
  } catch (error) {
    throw new ReleaseError(`\`${[command, ...args].join(' ')}\` failed in ${options.cwd}.`, {
      cause: error,
    });
  }
}
