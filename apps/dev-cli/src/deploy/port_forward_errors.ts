/** A local port a tunnel binds, and the process already listening on it. */
export interface OccupiedPort {
  command: string;
  pid: number;
  port: number;
}

/**
 * Thrown when a local port a tunnel needs is already held. The usual holder is a
 * `kubectl port-forward` orphaned by a supervisor that died without its process
 * group: it keeps the listening socket after its API-server stream breaks, so the
 * port stays bound by a tunnel that carries no traffic.
 */
export class PortsInUseError extends Error {
  readonly ports: readonly OccupiedPort[];

  constructor(ports: readonly OccupiedPort[]) {
    const held = ports.map(({ command, pid, port }) => `  ${port}: PID ${pid} (${command})`);
    super(
      [
        `Cannot start port forwarding. ${ports.length === 1 ? 'A local port is' : 'Local ports are'} already in use:`,
        ...held,
        `Stop the holder of each port (kill ${ports.map(({ pid }) => pid).join(' ')}) and run the command again.`,
      ].join('\n'),
    );
    this.name = 'PortsInUseError';
    this.ports = ports;
  }

  static is(value: unknown): value is PortsInUseError {
    return value instanceof PortsInUseError;
  }
}
