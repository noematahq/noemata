import { parseCallList } from '@noemata/clickhouse-sql/call_list.ts';
import { parseTypeNameSyntax } from '@noemata/clickhouse-sql/parser.ts';
import type { ResourceSupport } from '../db/resources/resource_driver.ts';

/** Checks in tests without a database driver that `type` parses as a ClickHouse data type. */
export function testColumnType(type: string): ResourceSupport {
  const syntax = parseTypeNameSyntax(type);
  return 'failure' in syntax
    ? { ok: false, reason: `${syntax.failure.reason} at offset ${syntax.failure.offset}` }
    : { ok: true };
}

/** Checks in tests without a database driver that `codec` is a ClickHouse codec list. */
export function testColumnCodec(codec: string): ResourceSupport {
  const syntax = parseCallList(codec);
  return 'failure' in syntax
    ? { ok: false, reason: `${syntax.failure.reason} at offset ${syntax.failure.offset}` }
    : { ok: true };
}

/** Checks in tests without a database driver that `type` is one ClickHouse skip index type. */
export function testIndexType(type: string): ResourceSupport {
  const syntax = parseCallList(type);
  if ('failure' in syntax) {
    return { ok: false, reason: `${syntax.failure.reason} at offset ${syntax.failure.offset}` };
  }
  return syntax.items.length === 1
    ? { ok: true }
    : { ok: false, reason: `expected one index type, found ${syntax.items.length}` };
}
