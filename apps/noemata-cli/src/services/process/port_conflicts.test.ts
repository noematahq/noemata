import { describe, expect, it } from 'vitest';
import { describePortConflicts, formatAddress, type PortConflict } from './port_conflicts.ts';
import type { PortListener } from './find_listeners.ts';

const CONFLICTS: PortConflict[] = [
  {
    service: 'clickhouse',
    state: 'conflict',
    conflicts: [
      { port: 8123, host: '127.0.0.1', label: 'HTTP', shiftable: true },
      { port: 9000, host: '127.0.0.1', label: 'native', shiftable: true },
    ],
  },
  {
    service: 'noemata',
    state: 'conflict',
    conflicts: [{ port: 3210, host: '::1', label: 'HTTP', shiftable: true }],
  },
];

const LISTENERS: PortListener[] = [
  { pid: 9332, command: 'kubectl', port: 8123, cwd: null },
  { pid: 14927, command: 'node', port: 3210, cwd: '/Users/dev/noemata' },
];

describe('formatAddress', () => {
  it('brackets an IPv6 host', () => {
    expect(formatAddress({ port: 3210, host: '::1' })).toBe('[::1]:3210');
    expect(formatAddress({ port: 8123, host: '127.0.0.1' })).toBe('127.0.0.1:8123');
  });
});

describe('describePortConflicts', () => {
  it('names the service that wants each port and the process holding it', () => {
    expect(describePortConflicts(CONFLICTS, LISTENERS).join('\n')).toMatchInlineSnapshot(`
      "ClickHouse      HTTP    127.0.0.1:8123  held by kubectl (pid 9332)
      ClickHouse      native  127.0.0.1:9000  held by another process
      Noemata server  HTTP    [::1]:3210      held by node (pid 14927) in /Users/dev/noemata"
    `);
  });
});
