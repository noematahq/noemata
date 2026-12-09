import * as clack from '@clack/prompts';
import { SERVICE_LABELS } from '../service_kind.ts';
import type { PortRequirement, ServicePortState } from './check_ports.ts';
import { findListenersOnPorts, type PortListener } from './find_listeners.ts';

export type PortConflict = Extract<ServicePortState, { state: 'conflict' }>;

/** The services whose ports are held by a process this project doesn't own. */
export function portConflicts(states: ServicePortState[]): PortConflict[] {
  return states.filter((state): state is PortConflict => state.state === 'conflict');
}

/** `127.0.0.1:8123`, or `[::1]:3210` for an IPv6 host. */
export function formatAddress(req: Pick<PortRequirement, 'port' | 'host'>): string {
  return req.host.includes(':') ? `[${req.host}]:${req.port}` : `${req.host}:${req.port}`;
}

/** `kubectl (pid 9332)`, with the holder's working directory when we can see it. */
function describeHolder(listener: PortListener | undefined): string {
  if (!listener) {
    return 'held by another process';
  }
  const where = listener.cwd === null ? '' : ` in ${listener.cwd}`;
  return `held by ${listener.command} (pid ${listener.pid})${where}`;
}

/**
 * Returns one aligned row per contended port with the service, port role,
 * address, and current holder. Pass listener details from
 * {@link findListenersOnPorts} to include process names.
 */
export function describePortConflicts(
  conflicts: PortConflict[],
  listeners: PortListener[],
): string[] {
  const byPort = new Map(listeners.map((listener) => [listener.port, listener]));
  const rows = conflicts.flatMap((conflict) =>
    conflict.conflicts.map((req) => ({
      service: SERVICE_LABELS[conflict.service],
      role: req.label,
      address: formatAddress(req),
      holder: describeHolder(byPort.get(req.port)),
    })),
  );

  const width = (pick: (row: (typeof rows)[number]) => string): number =>
    Math.max(...rows.map((row) => pick(row).length));
  const serviceWidth = width((row) => row.service);
  const roleWidth = width((row) => row.role);
  const addressWidth = width((row) => row.address);

  return rows.map(
    (row) =>
      `${row.service.padEnd(serviceWidth)}  ${row.role.padEnd(roleWidth)}  ` +
      `${row.address.padEnd(addressWidth)}  ${row.holder}`,
  );
}

/**
 * Reports each required port that is held by another process. The report
 * includes process names when `lsof` can identify them.
 */
export function reportPortConflicts(conflicts: PortConflict[]): void {
  const ports = conflicts.flatMap((conflict) => conflict.conflicts.map((req) => req.port));
  const rows = describePortConflicts(conflicts, findListenersOnPorts(ports));
  clack.log.error(`Ports Noemata needs are taken by other processes:\n${rows.join('\n')}`);
}

/** The remedy that applies to any contended port: the holder may be one of ours. */
const STALE_HOLDER_REMEDY =
  'If a holder is a stale Noemata process, stop it with `noemata compose stop` (this project) ' +
  'or `noemata compose kill` (any project or worktree).';

/** Lists ways to resolve a port conflict after the shift offer. */
export function reportPortConflictRemedies(): void {
  clack.log.info(
    `Free those ports, or move Noemata onto others with --shift-ports or \`noemata config\`.\n${STALE_HOLDER_REMEDY}`,
  );
}

/**
 * Reports a UI server port set by `server.overrides.yml` or a
 * `NOEMATA_API_SERVER_*` variable. These settings cannot be changed through
 * `noemata config`, which updates `noemata.json`.
 */
export function reportImmovablePort(req: Pick<PortRequirement, 'port' | 'host'>): void {
  clack.log.warn(
    `The Noemata UI's port is fixed at ${formatAddress(req)} by ` +
      '`config/server/server.overrides.yml` or a `NOEMATA_API_SERVER_*` variable rather than by ' +
      "noemata.json, so moving this project's ports cannot move it. Free that port, or change " +
      `it where it is set.\n${STALE_HOLDER_REMEDY}`,
  );
}
