import { SQLParseError } from '@noemata/clickhouse-sql/parse_error.ts';
import { parseTypeNameSyntax } from '@noemata/clickhouse-sql/parser.ts';
import type { ResourceSupport } from '@noemata/frames/shared/db/resources/resource_driver.ts';

/**
 * Checks that `type` parses as a ClickHouse data type, such as
 * `Map(LowCardinality(String), String)`. A column modifier after the type,
 * such as `CODEC` or `DEFAULT`, is refused.
 */
export function clickhouseColumnType(type: string): ResourceSupport {
  const syntax = parseTypeNameSyntax(type);
  return 'failure' in syntax
    ? { ok: false, reason: SQLParseError.from(syntax.failure).message }
    : { ok: true };
}
