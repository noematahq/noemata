import { describe, expect, it } from 'vitest';
import { INTERNAL_PORT_FORWARD_COMMAND, parsePortForwardCommand } from './port_forward_commands.ts';

describe('parsePortForwardCommand', () => {
  it('accepts each command and the internal supervisor command', () => {
    expect(['up', 'down', 'restart', 'status'].map((c) => parsePortForwardCommand([c]))).toEqual([
      'up',
      'down',
      'restart',
      'status',
    ]);
    expect(parsePortForwardCommand([INTERNAL_PORT_FORWARD_COMMAND])).toBe(
      INTERNAL_PORT_FORWARD_COMMAND,
    );
  });

  it('rejects an extra positional rather than ignoring it', () => {
    // The first positional alone no longer decides the command, so the older
    // `port-forward down` spelling exits instead of starting the supervisor.
    expect(() => parsePortForwardCommand(['port-forward', 'down'])).toThrowError(
      'Unknown command "port-forward". Usage: pnpm port-forward <up|down|restart|status>',
    );
    expect(() => parsePortForwardCommand(['up', 'now'])).toThrowError(
      'Unexpected argument "now". Usage: pnpm port-forward <up|down|restart|status>',
    );
  });

  it('reports usage when no command is given', () => {
    expect(() => parsePortForwardCommand([])).toThrowError(
      'Missing command. Usage: pnpm port-forward <up|down|restart|status>',
    );
  });
});
