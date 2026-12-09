import { describe, expect, it } from 'vitest';
import {
  ARROW_STREAM_DEFAULTS,
  ARROW_STREAM_SETTINGS,
  applyResultCompression,
  clientResultCompression,
  withArrowStreamFormat,
  withArrowStreamSettings,
} from './result_transport.ts';

describe('result transport contract', () => {
  it('asks ClickHouse not to compress the result', () => {
    // The whole point: ClickHouse defaults this to `lz4_frame`, which is
    // larger once the transport compresses and slower to read.
    expect(ARROW_STREAM_SETTINGS).toEqual({ output_format_arrow_compression_method: 'none' });
  });

  it('appends the format on its own line', () => {
    expect(withArrowStreamFormat('SELECT 1')).toBe('SELECT 1\nFORMAT ArrowStream');
  });

  it('asks for LowCardinality columns as dictionaries by default', () => {
    expect(ARROW_STREAM_DEFAULTS).toEqual({ output_format_arrow_low_cardinality_as_dictionary: 1 });
  });

  it('keeps a caller’s own settings', () => {
    expect(withArrowStreamSettings({ max_threads: 4 })).toEqual({
      max_threads: 4,
      output_format_arrow_low_cardinality_as_dictionary: 1,
      output_format_arrow_compression_method: 'none',
    });
  });

  it('is defined without any caller settings', () => {
    expect(withArrowStreamSettings(undefined)).toEqual({
      output_format_arrow_low_cardinality_as_dictionary: 1,
      output_format_arrow_compression_method: 'none',
    });
  });

  it('lets a caller turn a default off', () => {
    expect(
      withArrowStreamSettings({ output_format_arrow_low_cardinality_as_dictionary: 0 }),
    ).toEqual({
      output_format_arrow_low_cardinality_as_dictionary: 0,
      output_format_arrow_compression_method: 'none',
    });
  });

  it('does not let a caller reintroduce a framing the decoder pays for', () => {
    expect(
      withArrowStreamSettings({ output_format_arrow_compression_method: 'lz4_frame' }),
    ).toMatchObject({ output_format_arrow_compression_method: 'none' });
  });

  it('asks a fetch request for gzip and enables compression when compression is on', () => {
    const url = new URL('http://ch.test:8123/?query_id=q');
    const headers = new Headers({ 'accept-encoding': 'gzip, deflate, br, zstd' });

    applyResultCompression(url, headers, true);

    // gzip is the only coding `@clickhouse/client` decodes.
    expect({ url: url.search, acceptEncoding: headers.get('accept-encoding') }).toEqual({
      url: '?query_id=q&enable_http_compression=1',
      acceptEncoding: 'gzip',
    });
  });

  it('asks a fetch request for an uncompressed result when compression is off', () => {
    // ClickHouse compresses by default whenever a request offers a coding.
    const url = new URL('http://ch.test:8123/?enable_http_compression=1');
    const headers = new Headers({ 'accept-encoding': 'gzip, deflate' });

    applyResultCompression(url, headers, false);

    expect({ url: url.search, acceptEncoding: headers.get('accept-encoding') }).toEqual({
      url: '',
      acceptEncoding: 'identity',
    });
  });

  it('maps compression onto the driver’s response compression', () => {
    // Without `response: true` the driver sends no `Accept-Encoding`.
    expect([clientResultCompression(true), clientResultCompression(false)]).toEqual([
      { response: true },
      { response: false },
    ]);
  });
});
