import { expect, it } from 'vitest';
import { createTestClient } from '../../testing/test_client.ts';
import { clickhouseResourceSQL } from './resource_sql.ts';

it('reads CHECK GRANT results and bound SELECT rows through the resource transport', async () => {
  const client = createTestClient();
  const lifetime = new AbortController();
  try {
    const sql = clickhouseResourceSQL(client);
    expect(await sql.query('CHECK GRANT SELECT ON system.one', {}, lifetime.signal)).toEqual([
      { result: 1 },
    ]);
    expect(await sql.query('SELECT {n:UInt32} AS n', { n: 42 }, lifetime.signal)).toEqual([
      { n: 42 },
    ]);
    expect(await sql.query('SELECT 1 WHERE 0', {}, lifetime.signal)).toEqual([]);
  } finally {
    lifetime.abort();
    await client.close();
  }
});
