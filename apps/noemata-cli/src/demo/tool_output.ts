import fsp from 'node:fs/promises';
import path from 'node:path';
import { execa } from 'execa';
import { DemoToolError } from './demo_errors.ts';

/** Lines of the log that a failure message includes. */
const FAILURE_TAIL_LINES = 20;

/** Creates or truncates `file` for {@link runTool} output. */
export async function startToolLog(file: string): Promise<string> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, '');
  return file;
}

export interface RunToolOptions {
  readonly binary: string;
  readonly args: readonly string[];
  /** What the command does, e.g. `k3d could not create the cluster`, for the failure message. */
  readonly step: string;
  /** The log the command line and output are appended to, or `null` to print them on the terminal. */
  readonly logFile: string | null;
  readonly env?: Record<string, string>;
  /** Text written to the command's stdin. */
  readonly input?: string;
}

/**
 * Runs a k3d or kubectl command. Throws {@link DemoToolError} with `step` and,
 * when `logFile` is set, the last lines of that log if the command fails.
 */
export async function runTool(options: RunToolOptions): Promise<void> {
  const { binary, args, logFile } = options;
  if (logFile !== null) {
    await fsp.appendFile(logFile, `\n$ ${path.basename(binary)} ${args.join(' ')}\n`);
  }
  const sink = logFile === null ? 'inherit' : { file: logFile, append: true };
  try {
    await execa(binary, args, {
      env: options.env,
      ...(options.input === undefined ? { stdin: 'inherit' } : { input: options.input }),
      stdout: sink,
      stderr: sink,
    });
  } catch (error) {
    if (logFile === null) {
      throw new DemoToolError(`${options.step}; see the output above.`, error);
    }
    const lines = (await fsp.readFile(logFile, 'utf8')).trimEnd().split('\n');
    const tail = lines.slice(-FAILURE_TAIL_LINES).join('\n');
    throw new DemoToolError(`${options.step}. The last lines of ${logFile}:\n${tail}`, error);
  }
}
