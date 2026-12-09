import { createServer } from 'node:http';
import { createClient } from '@clickhouse/client';
import { expect, it } from 'vitest';
import { assertResourceGrants } from './resource_grants.ts';
import { clickhouseResourceSQL } from './resource_sql.ts';

it('checks grants through the HTTP client without appending a SQL FORMAT clause', async () => {
  const requests: { sql: string; format: string | null }[] = [];
  const server = createServer(async (request, response) => {
    let sql = '';
    for await (const chunk of request) {
      sql += chunk;
    }
    requests.push({
      sql: sql.trim(),
      format: new URL(request.url!, 'http://localhost').searchParams.get('default_format'),
    });
    response.end('{"result":1}\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected a TCP address');
  }
  const client = createClient({ url: `http://127.0.0.1:${address.port}` });
  const lifetime = new AbortController();
  try {
    await assertResourceGrants(
      clickhouseResourceSQL(client),
      [{ table: 'default.events', privilege: 'SELECT' }],
      lifetime.signal,
    );
    expect(requests).toEqual([
      { sql: 'CHECK GRANT SELECT ON default.events', format: 'JSONEachRow' },
    ]);
  } finally {
    lifetime.abort();
    await client.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
