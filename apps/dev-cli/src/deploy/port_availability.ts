import { execa } from 'execa';
import { type OccupiedPort, PortsInUseError } from './port_forward_errors.ts';

/** Resolves the process listening on a local TCP port, or null when the port is free. */
export type PortOwnerProbe = (port: number) => Promise<OccupiedPort | null>;

/** The full command line of a running process, or null when no such process exists. */
export async function processCommand(pid: number): Promise<string | null> {
  try {
    const result = await execa('ps', ['-ww', '-p', String(pid), '-o', 'command=']);
    return result.stdout.trim() || null;
  } catch {
    return null;
  }
}

const lsofPortOwner: PortOwnerProbe = async (port) => {
  let stdout: string;
  try {
    // `-t` prints bare PIDs. lsof exits non-zero when nothing listens, which execa throws on.
    ({ stdout } = await execa('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']));
  } catch {
    return null;
  }
  const pid = Number(stdout.trim().split('\n')[0]);
  if (!Number.isInteger(pid)) {
    return null;
  }
  // A process that exits between the two calls leaves the port free.
  const command = await processCommand(pid);
  return command === null ? null : { command, pid, port };
};

/**
 * Fails before the supervisor spawns when a local port a tunnel binds is taken, so the
 * holder's PID is reported instead of surfacing as a readiness timeout whose cause is
 * only in the supervisor log.
 */
export async function assertPortsAvailable(
  ports: readonly number[],
  probe: PortOwnerProbe = lsofPortOwner,
): Promise<void> {
  const owners = await Promise.all(ports.map((port) => probe(port)));
  const occupied = owners.filter((owner): owner is OccupiedPort => owner !== null);
  if (occupied.length > 0) {
    throw new PortsInUseError(occupied);
  }
}
