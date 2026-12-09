import { describe, expect, it } from 'vitest';
import { assertPortsAvailable, type PortOwnerProbe } from './port_availability.ts';
import { PortsInUseError } from './port_forward_errors.ts';

const holders: Record<number, string> = {
  8123: 'kubectl port-forward -n otel-demo svc/clickhouse 8123:8123',
  9000: 'kubectl port-forward -n otel-demo svc/clickhouse 9000:9000',
};

const probe: PortOwnerProbe = async (port) => {
  const command = holders[port];
  return command ? { command, pid: 99_000 + port, port } : null;
};

describe('assertPortsAvailable', () => {
  it('resolves when every port is free', async () => {
    await expect(assertPortsAvailable([3210, 4318], probe)).resolves.toBeUndefined();
  });

  it('names every held port with the PID holding it', async () => {
    const error = await assertPortsAvailable([8123, 8080, 9000], probe).catch(
      (cause: unknown) => cause,
    );

    expect(PortsInUseError.is(error)).toBe(true);
    expect((error as PortsInUseError).ports).toEqual([
      { command: holders[8123], pid: 107_123, port: 8123 },
      { command: holders[9000], pid: 108_000, port: 9000 },
    ]);
    expect((error as PortsInUseError).message).toBe(
      [
        'Cannot start port forwarding. Local ports are already in use:',
        `  8123: PID 107123 (${holders[8123]})`,
        `  9000: PID 108000 (${holders[9000]})`,
        'Stop the holder of each port (kill 107123 108000) and run the command again.',
      ].join('\n'),
    );
  });

  it('uses the singular form for one held port', async () => {
    const error = await assertPortsAvailable([9000], probe).catch((cause: unknown) => cause);

    expect((error as PortsInUseError).message).toContain('A local port is already in use:');
  });
});
