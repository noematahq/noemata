import { execFileSync } from 'node:child_process';

/**
 * Runs `lsof`, tolerating its non-zero exit when it can't stat some processes
 * (other users' PIDs) — partial stdout is still valid. A missing binary or no
 * output yields `null`.
 */
function lsof(args: string[]): string | null {
  try {
    return execFileSync('lsof', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (error) {
    const stdout = (error as { stdout?: string }).stdout;
    return typeof stdout === 'string' && stdout.length > 0 ? stdout : null;
  }
}

/** A process discovered by the TCP port it listens on. */
export interface PortListener {
  pid: number;
  /** Executable name as `lsof` reports it, e.g. `clickhouse` or `node`. */
  command: string;
  port: number;
  /** Working directory of the process, if resolvable. */
  cwd: string | null;
}

/** Maps each given PID to its current working directory via `lsof -d cwd`. */
export function cwdForPids(pids: number[]): Map<number, string> {
  const cwds = new Map<number, string>();
  if (pids.length === 0) {
    return cwds;
  }
  const output = lsof(['-p', pids.join(','), '-a', '-d', 'cwd', '-F', 'pn']);
  if (output === null) {
    return cwds;
  }
  let pid: number | null = null;
  for (const line of output.split('\n')) {
    if (line.length === 0) {
      continue;
    }
    const value = line.slice(1);
    if (line[0] === 'p') {
      pid = Number(value);
    } else if (line[0] === 'n' && pid !== null) {
      cwds.set(pid, value.replace(/ \(deleted\)$/, ''));
    }
  }
  return cwds;
}

/**
 * Processes listening on any of the given TCP ports, with their working
 * directory attached. Excludes this process and its parent.
 *
 * Matching is by port alone, not by bound address: a listener on `0.0.0.0` and
 * one on `127.0.0.1` are equally the reason our own bind would fail.
 */
export function findListenersOnPorts(ports: number[]): PortListener[] {
  if (ports.length === 0) {
    return [];
  }
  const wanted = new Set(ports);
  const output = lsof(['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn']);
  if (output === null) {
    return [];
  }

  const found: Array<Omit<PortListener, 'cwd'>> = [];
  let pid: number | null = null;
  let command = '';
  for (const line of output.split('\n')) {
    if (line.length === 0) {
      continue;
    }
    const value = line.slice(1);
    switch (line[0]) {
      case 'p':
        pid = Number(value);
        command = '';
        break;
      case 'c':
        command = value;
        break;
      case 'n': {
        const port = Number(value.slice(value.lastIndexOf(':') + 1));
        if (
          pid !== null &&
          Number.isInteger(pid) &&
          pid !== process.pid &&
          pid !== process.ppid &&
          wanted.has(port)
        ) {
          found.push({ pid, command, port });
        }
        break;
      }
    }
  }

  const cwds = cwdForPids([...new Set(found.map((entry) => entry.pid))]);
  return found.map((entry) => ({ ...entry, cwd: cwds.get(entry.pid) ?? null }));
}
