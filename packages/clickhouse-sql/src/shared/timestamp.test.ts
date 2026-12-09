import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from './dialect.ts';

describe('epoch_millis macro', () => {
  it('expands to toUnixTimestamp64Milli(toDateTime64(<expr>, 3, UTC))', () => {
    expect(clickhouseDialect.render(q.uncached.epochMillis(q.uncached.ident('bucket'))).sql).toBe(
      "toUnixTimestamp64Milli(toDateTime64(bucket, 3, 'UTC'))",
    );
  });
});

describe('from_epoch_millis macro', () => {
  it("expands to fromUnixTimestamp64Milli(<expr>, 'UTC')", () => {
    expect(clickhouseDialect.render(q.uncached.fromEpochMillis(q.uncached.ident('at'))).sql).toBe(
      "fromUnixTimestamp64Milli(at, 'UTC')",
    );
  });
});

describe('iso_timestamp macro', () => {
  it("expands to concat(substring(formatDateTime(toDateTime64(<expr>, 3, UTC), fmt, UTC), 1, 23), 'Z')", () => {
    expect(clickhouseDialect.render(q.uncached.isoTimestamp(q.uncached.ident('bucket'))).sql).toBe(
      "concat(substring(formatDateTime(toDateTime64(bucket, 3, 'UTC'), '%Y-%m-%dT%H:%i:%S.%f', 'UTC'), 1, 23), 'Z')",
    );
  });
});
