import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Arguments for reading one process's start time with `ps`. */
function psArguments(pid: number): string[] {
  return ['-o', 'lstart=', '-p', String(pid)];
}

/** Makes `ps` return start times in the `C` locale. */
const PS_ENV = { ...process.env, LC_ALL: 'C' };

/**
 * Parses field 22 from `/proc/<pid>/stat`. The command name can contain spaces
 * and parentheses. The parser counts fields from the last `)`.
 */
export function startTimeFromStat(stat: string): string | null {
  return (
    stat
      .slice(stat.lastIndexOf(')') + 1)
      .trim()
      .split(' ')[19] ?? null
  );
}

/** Returns a process start-time token, or `null` when unavailable. Linux reads `/proc`; other systems use `ps`. */
export async function processStartTime(pid: number): Promise<string | null> {
  try {
    if (process.platform === 'linux') {
      return startTimeFromStat(await readFile(`/proc/${pid}/stat`, 'utf8'));
    }
    const { stdout } = await execFileAsync('ps', psArguments(pid), { env: PS_ENV });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** Returns a process start-time token synchronously, or `null` when unavailable. */
export function processStartTimeSync(pid: number): string | null {
  try {
    if (process.platform === 'linux') {
      return startTimeFromStat(readFileSync(`/proc/${pid}/stat`, 'utf8'));
    }
    return execFileSync('ps', psArguments(pid), { env: PS_ENV, encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}
