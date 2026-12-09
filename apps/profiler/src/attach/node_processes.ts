import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';

const execFile = promisify(execFileCb);

export interface NodeProcessInfo {
  pid: number;
  command: string;
  ports: number[];
}

/**
 * Match common Node binary names anywhere on PATH or in a command line:
 * `node`, `nodejs`, `node20` / `node22` / `node-current` (any digits or
 * `-` suffix), with a path / start-of-string / whitespace anchor on the
 * left and a path-separator / whitespace / end-of-string / arg-delimiter
 * on the right.
 */
export const NODE_COMMAND_RE = /(?:^|[\s/])(?:node|nodejs)(?:\d+|-[\w-]+)?(?:\s|$|\/)/;

/**
 * List Node.js processes visible to the current user on macOS / Linux,
 * optionally filtered by `grep`.
 *
 * `ps -eo pid,command` and `lsof -nP -iTCP -sTCP:LISTEN -F pcPn` run in
 * parallel — the port lookup is non-fatal: missing `lsof` just yields
 * empty `ports[]` for every entry.
 */
export async function listNodeProcesses(grep = ''): Promise<NodeProcessInfo[]> {
  const [psResult, pidToPorts] = await Promise.all([
    execFile('ps', ['-eo', 'pid=,command=']).catch(() => null),
    collectListeningPorts(),
  ]);

  if (!psResult) {
    return [];
  }

  const ownPid = process.pid;

  const candidates: NodeProcessInfo[] = [];
  for (const line of psResult.stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const match = trimmed.match(/^(\d+)\s+(.*)$/);
    if (!match) {
      continue;
    }
    const pid = Number(match[1]);
    const command = match[2];
    if (pid === ownPid) {
      continue;
    }
    if (!NODE_COMMAND_RE.test(command)) {
      continue;
    }
    if (grep && !command.includes(grep)) {
      continue;
    }
    candidates.push({ pid, command, ports: pidToPorts.get(pid) ?? [] });
  }
  return candidates;
}

/**
 * Parse the field-prefixed output of `lsof -F pcPn`.
 *
 * lsof groups its output into "process sets" prefaced by `p<pid>` and
 * `c<command>`, followed by zero or more "file sets" prefaced by
 * `f<fd>` and various `t...` / `P...` / `n...` lines. Field-prefix
 * format is robust against commands or filenames containing spaces,
 * which the default columnar output is not.
 */
async function collectListeningPorts(): Promise<Map<number, number[]>> {
  const result = await execFile('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pn']).catch(
    () => null,
  );
  const map = new Map<number, number[]>();
  if (!result) {
    return map;
  }
  let currentPid: number | undefined;
  for (const rawLine of result.stdout.split('\n')) {
    if (!rawLine) {
      continue;
    }
    const tag = rawLine.charCodeAt(0);
    const value = rawLine.slice(1);
    // 'p' = pid (starts a new process set)
    if (tag === 112) {
      const pid = Number(value);
      currentPid = Number.isFinite(pid) && pid > 0 ? pid : undefined;
      continue;
    }
    // 'n' = name of the listening socket, e.g. "*:8080", "127.0.0.1:9229"
    if (tag === 110 && currentPid !== undefined) {
      const portMatch = value.match(/:(\d+)$/);
      if (!portMatch) {
        continue;
      }
      const port = Number(portMatch[1]);
      const existing = map.get(currentPid) ?? [];
      if (!existing.includes(port)) {
        existing.push(port);
      }
      map.set(currentPid, existing);
    }
  }
  return map;
}

/** Resolve the PID of a process listening on `port`, or undefined. */
export async function pidAtPort(port: number): Promise<number | undefined> {
  const result = await execFile('lsof', ['-ti', `:${port}`]).catch(() => null);
  if (!result) {
    return undefined;
  }
  const pid = Number(result.stdout.trim().split('\n')[0]);
  return Number.isFinite(pid) && pid > 0 ? pid : undefined;
}
