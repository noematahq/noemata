import { parseCallList } from '@noemata/clickhouse-sql/call_list.ts';
import type { ResourceSupport } from '@noemata/frames/shared/db/resources/resource_driver.ts';

/**
 * Checks that `codec` is a ClickHouse codec list without the `CODEC(...)`
 * wrapper, such as `Delta(8), ZSTD(1)`. The check reads the syntax only: it
 * does not know which codecs exist.
 */
export function clickhouseColumnCodec(codec: string): ResourceSupport {
  const syntax = parseCallList(codec);
  return 'failure' in syntax ? refused(syntax.failure) : { ok: true };
}

/**
 * Checks that `type` is one ClickHouse skip index type, such as `minmax` or
 * `bloom_filter(0.01)`. The check reads the syntax only: it does not know
 * which index types exist.
 */
export function clickhouseIndexType(type: string): ResourceSupport {
  const syntax = parseCallList(type);
  if ('failure' in syntax) {
    return refused(syntax.failure);
  }
  return syntax.items.length === 1
    ? { ok: true }
    : { ok: false, reason: `expected one index type, found ${syntax.items.length}` };
}

function refused(failure: { reason: string; offset: number }): ResourceSupport {
  return { ok: false, reason: `${failure.reason} at offset ${failure.offset}` };
}
