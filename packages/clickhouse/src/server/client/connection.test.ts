import { ClickHouseError } from '@clickhouse/client';
import { describe, expect, it, vi } from 'vitest';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import { ClickHouseConnection } from './connection.ts';

describe('ClickHouseConnection', () => {
  it.each([
    { compression: true, acceptEncoding: 'gzip', search: '?enable_http_compression=1' },
    { compression: false, acceptEncoding: 'identity', search: '' },
  ])(
    "sends the connection's credentials and result coding on its `fetch` (compression $compression)",
    async ({ compression, acceptEncoding, search }) => {
      const sent = vi.fn(async (_url: URL, _init?: RequestInit) => new Response('ok'));
      vi.stubGlobal('fetch', sent);
      try {
        const client = {} as unknown as ClickHouseClientLike;
        const connection = new ClickHouseConnection({
          compression,
          auth: { username: 'jane', password: 'secret' },
          database: 'default',
          client,
          adminClient: client,
          hosts: 'http://127.0.0.1:8123',
          limiter: undefined,
          coordination: null,
        });
        await connection.fetch('http://127.0.0.1:8123/', { headers: { 'x-custom': '1' } });
        const [url, init] = sent.mock.calls[0]!;
        expect({
          search: url.search,
          headers: Object.fromEntries(new Headers(init?.headers)),
        }).toEqual({
          search,
          headers: {
            'accept-encoding': acceptEncoding,
            'x-clickhouse-key': 'secret',
            'x-clickhouse-user': 'jane',
            'x-custom': '1',
          },
        });
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it('rejects a relative URL with a TypeError', async () => {
    const client = {} as unknown as ClickHouseClientLike;
    const connection = new ClickHouseConnection({
      compression: true,
      auth: { username: 'jane', password: 'secret' },
      database: 'default',
      client,
      adminClient: client,
      hosts: 'http://127.0.0.1:8123',
      limiter: undefined,
      coordination: null,
    });
    const sent = connection.fetch('/relative', { method: 'POST' });
    await expect(sent).rejects.toThrow(TypeError);
  });
  describe('serverVersions', () => {
    /** A connection whose admin client answers `respond` for each query. */
    function connectionAnswering(respond: (query: string) => string[]) {
      const queries: string[] = [];
      const adminClient = {
        query: vi.fn(async ({ query }: { query: string }) => {
          queries.push(query);
          const versions = respond(query);
          return { json: async () => versions.map((version) => ({ version })) };
        }),
      } as unknown as ClickHouseClientLike;
      const connection = new ClickHouseConnection({
        compression: true,
        auth: { username: 'jane', password: 'secret' },
        database: 'default',
        client: adminClient,
        adminClient,
        hosts: 'http://127.0.0.1:8123',
        limiter: undefined,
        coordination: null,
      });
      return { connection, queries };
    }

    it('reads every replica of the cluster', async () => {
      const { connection, queries } = connectionAnswering(() => ['26.6.1.2455', '26.8.1.1']);
      expect(await connection.serverVersions('default', null)).toEqual(['26.6.1.2455', '26.8.1.1']);
      expect(queries).toEqual([
        'SELECT DISTINCT version() AS version FROM clusterAllReplicas({cluster:String}, system.one)',
      ]);
    });

    it('reads the connected server without a cluster or when ClickHouse refuses the cluster read', async () => {
      const { connection, queries } = connectionAnswering((query) => {
        if (query.includes('clusterAllReplicas')) {
          throw new ClickHouseError({
            message: 'no cluster',
            code: '701',
            type: 'CLUSTER_DOESNT_EXIST',
          });
        }
        return ['26.6.1.2455'];
      });
      expect(await connection.serverVersions(null, null)).toEqual(['26.6.1.2455']);
      expect(await connection.serverVersions('missing', null)).toEqual(['26.6.1.2455']);
      expect(queries).toEqual([
        'SELECT version() AS version',
        'SELECT DISTINCT version() AS version FROM clusterAllReplicas({cluster:String}, system.one)',
        'SELECT version() AS version',
      ]);
    });

    it('rethrows a failure that ClickHouse did not report', async () => {
      const { connection } = connectionAnswering(() => {
        throw new Error('connect ECONNREFUSED');
      });
      await expect(connection.serverVersions('default', null)).rejects.toThrow('ECONNREFUSED');
    });
  });
});
