import { describe, expect, it } from 'vitest';
import { TEST_CLICKHOUSE_URL } from '../testing/test_client.ts';
import { isChDBEngine } from '../testing/test_engine.ts';
import {
  ARROW_STREAM_CONTENT_TYPE,
  applyResultCompression,
  withArrowStreamFormat,
  withArrowStreamSettings,
} from './result_transport.ts';

/**
 * Checks ClickHouse's HTTP response headers against a real server because chDB
 * has no HTTP layer. Run with `NOEMATA_CH_ENGINE=docker`.
 */
describe.skipIf(isChDBEngine())('ArrowStream result transport', () => {
  /** POSTs `body` with the ArrowStream settings and the result coding for `compression`. */
  async function post(body: BodyInit, compression = true): Promise<Response> {
    const url = new URL(TEST_CLICKHOUSE_URL);
    for (const [key, value] of Object.entries(withArrowStreamSettings(undefined))) {
      url.searchParams.set(key, String(value));
    }
    const headers = new Headers();
    applyResultCompression(url, headers, compression);
    return fetch(url, { method: 'POST', body, headers });
  }

  async function query(sql: string): Promise<Response> {
    return post(withArrowStreamFormat(sql));
  }

  it('labels a result with the content type the server compresses', async () => {
    const response = await query('SELECT number, toString(number) FROM numbers(1000)');

    // ClickHouse rejects an unknown setting outright, so reaching 200 also
    // proves `output_format_arrow_compression_method` is still spelled right.
    expect(response.status).toBe(200);
    // The proxy forwards ClickHouse's Content-Type, which determines whether
    // `@fastify/compress` compresses the response.
    expect(response.headers.get('content-type')).toBe(ARROW_STREAM_CONTENT_TYPE);

    await response.arrayBuffer();
  });

  it.each([
    { compression: true, encoding: 'gzip' },
    { compression: false, encoding: null },
  ])(
    'returns $encoding for both request shapes when compression is $compression',
    async ({ compression, encoding }) => {
      const external = new FormData();
      external.append('query', withArrowStreamFormat('SELECT * FROM ext'));
      external.append('ext_format', 'TSV');
      external.append('ext_structure', 'n UInt64');
      external.append('ext', new Blob(['1\n2\n']));
      const responses = await Promise.all([
        post(withArrowStreamFormat('SELECT number FROM numbers(1000)'), compression),
        post(external, compression),
      ]);

      expect(
        responses.map((response) => [response.status, response.headers.get('content-encoding')]),
      ).toEqual([
        [200, encoding],
        [200, encoding],
      ]);
      await Promise.all(responses.map((response) => response.arrayBuffer()));
    },
  );
});
