import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClickHouseChannel } from '@noemata/clickhouse/client/channel.ts';
import { ClickHouseConnection } from '@noemata/clickhouse/client/connection.ts';
import {
  detectClickHouseCompatibility,
  oldestMinorVersion,
} from './detect_clickhouse_compatibility.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

it('reports each connection failure instead of only the aggregate heading', async () => {
  vi.spyOn(ClickHouseChannel, 'open').mockImplementation(
    async (options) => new ClickHouseChannel(options),
  );
  vi.spyOn(ClickHouseConnection.prototype, 'serverVersions').mockRejectedValue(
    new AggregateError([
      new Error('connect ECONNREFUSED ::1:18123'),
      new Error('connect ECONNREFUSED 127.0.0.1:18123\nAdditional advice'),
    ]),
  );
  const lifetime = new AbortController();
  try {
    expect(
      await detectClickHouseCompatibility(
        { clickhouse: { external: { hosts: 'http://localhost:18123' } } },
        0,
        { username: 'default', password: '' },
        lifetime.signal,
      ),
    ).toEqual({
      unreachable: {
        reason: 'connect ECONNREFUSED ::1:18123; connect ECONNREFUSED 127.0.0.1:18123',
      },
    });
  } finally {
    lifetime.abort();
  }
});

describe('oldestMinorVersion', () => {
  it('returns the oldest release as major.minor', () => {
    expect(oldestMinorVersion(['26.10.2.103', '26.6.1.2455', '26.9.1.1'])).toBe('26.6');
    expect(oldestMinorVersion(['26.6.1.2455'])).toBe('26.6');
    expect(oldestMinorVersion([])).toBeNull();
  });
});
