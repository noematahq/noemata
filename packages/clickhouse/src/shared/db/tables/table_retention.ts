import { decodeQuotedIdentifier, quoteIdentifierIfNeeded } from '@noemata/clickhouse-sql/text.ts';
import type { TableRetention } from '@noemata/db/resources/table_declaration.ts';

/** One `TTL` rule of a table: a row expires `keepSeconds` after the value of `column`. */
export interface RetentionRule {
  column: string;
  keepSeconds: number;
}

const UNIT_SECONDS = { s: 1, m: 60, h: 3600, d: 86_400 } as const;

/** The interval functions of a fixed length, longest first, with their length in seconds. */
const INTERVALS = [
  ['toIntervalWeek', 604_800],
  ['toIntervalDay', 86_400],
  ['toIntervalHour', 3600],
  ['toIntervalMinute', 60],
  ['toIntervalSecond', 1],
] as const;

const KEEP = /^([1-9][0-9]*)(s|m|h|d)$/;

/** Whether `keep` is a duration that {@link retentionRules} reads, such as `7d`. */
export function isRetentionDuration(keep: string): boolean {
  return KEEP.test(keep);
}

/**
 * Returns the `TTL` rules that `retention` declares. A declaration has one
 * rule; the result is a list because a table can have several.
 */
export function retentionRules(retention: TableRetention): RetentionRule[] {
  const match = KEEP.exec(retention.keep);
  if (match === null) {
    throw new Error(`"${retention.keep}" is not a retention duration such as 7d`);
  }
  const unit = match[2] as keyof typeof UNIT_SECONDS;
  return [{ column: retention.column, keepSeconds: Number(match[1]) * UNIT_SECONDS[unit] }];
}

/**
 * Renders `rules` as the text of a `TTL` clause, such as
 * `toDateTime(Timestamp) + toIntervalDay(7)`. Each interval uses the longest
 * of day, hour, minute, and second that divides it, which is the form the
 * OpenTelemetry Collector's ClickHouse exporter writes.
 */
export function renderRetention(rules: readonly RetentionRule[]): string {
  return rules
    .map(({ column, keepSeconds }) => {
      const [name, seconds] = INTERVALS.find(
        ([name, seconds]) => name !== 'toIntervalWeek' && keepSeconds % seconds === 0,
      )!;
      return `toDateTime(${quoteIdentifierIfNeeded(column)}) + ${name}(${keepSeconds / seconds})`;
    })
    .join(', ');
}

const IDENTIFIER = '([A-Za-z_][A-Za-z0-9_]*|`(?:[^`\\\\]|\\\\.|``)*`)';
const RULE = new RegExp(
  `^(?:toDateTime\\(${IDENTIFIER}\\)|${IDENTIFIER}) \\+ (${INTERVALS.map(([name]) => name).join('|')})\\(([0-9]+)\\)$`,
);

/**
 * Reads the rules of `ttl`, the `TTL` clause that the catalog reports for a
 * table. Returns `null` for a clause that a `retention` field cannot declare,
 * such as one with several rules, a `WHERE`, or an interval of months.
 */
export function catalogRetentionRules(ttl: string): RetentionRule[] | null {
  const match = RULE.exec(ttl.trim());
  if (match === null) {
    return null;
  }
  const identifier = match[1] ?? match[2]!;
  const seconds = INTERVALS.find(([name]) => name === match[3])![1];
  return [
    {
      column: identifier.startsWith('`') ? decodeQuotedIdentifier(identifier) : identifier,
      keepSeconds: Number(match[4]) * seconds,
    },
  ];
}

/** Whether `a` and `b` expire the same rows. */
export function sameRetention(a: readonly RetentionRule[], b: readonly RetentionRule[]): boolean {
  return (
    a.length === b.length &&
    a.every((rule, i) => rule.column === b[i]!.column && rule.keepSeconds === b[i]!.keepSeconds)
  );
}
