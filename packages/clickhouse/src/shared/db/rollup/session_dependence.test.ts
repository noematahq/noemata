import { describe, expect, it } from 'vitest';
import { parseExpression } from '@noemata/clickhouse-sql/parser.ts';
import { sessionDependence, sessionDependenceOf } from './session_dependence.ts';

describe('sessionDependence', () => {
  it.each([
    'lower(ServiceName)',
    "countIf(StatusCode = 'Error')",
    'toHour(Timestamp)',
    'toYYYYMMDD(Timestamp)',
    "formatDateTime(Timestamp, '%F %T')",
    "dateName('day', Timestamp)",
    'EXTRACT(DAY FROM Timestamp)',
    "toHour(toStartOfHour(Timestamp, 'UTC'))",
    "toHour(toTimeZone(Timestamp, 'Asia/Tokyo'))",
    "toStartOfInterval(Timestamp, INTERVAL 1 HOUR, 'UTC')",
    "toDate(Timestamp, 'UTC')",
    "toUnixTimestamp64Nano(toDateTime64(Timestamp, 9, 'UTC'))",
    "parseDateTime64BestEffortOrNull(LogAttributes['timestamp'], 3, 'UTC')",
    "CAST(Body AS DateTime('UTC'))",
    "Timestamp >= '2026-01-01 00:00:00'",
    'serverTimezone()',
  ])('accepts %s', (sql) => {
    expect(sessionDependence(sql, 'a materialized view')).toBeUndefined();
  });

  it.each([
    ['toHour(toStartOfHour(Timestamp))', 'calls toHour without a time zone argument'],
    ['toStartOfHour(Timestamp)', 'calls toStartOfHour without a time zone argument'],
    [
      'toStartOfInterval(Timestamp, INTERVAL 1 HOUR)',
      'calls toStartOfInterval without a time zone argument',
    ],
    ['toDate(Timestamp)', 'calls toDate without a time zone argument'],
    ['toDayOfWeek(Timestamp)', 'calls toDayOfWeek without a time zone argument'],
    ['toUnixTimestamp(Body)', 'calls toUnixTimestamp without a time zone argument'],
    ['toDateTime(Duration)', 'calls toDateTime without a time zone argument'],
    [
      "parseDateTime64BestEffortOrNull(LogAttributes['timestamp'])",
      'calls parseDateTime64BestEffortOrNull without a time zone argument',
    ],
    [
      'quantile(0.9)(toHour(toStartOfHour(Timestamp)))',
      'calls toHour without a time zone argument',
    ],
    ['Timestamp + INTERVAL 1 HOUR', 'adds an interval to a date and time with plus'],
    ['addHours(Timestamp, 1)', 'adds an interval to a date and time with addHours'],
    ['CAST(Body AS DateTime)', 'casts to DateTime, which names no time zone'],
    ["CAST(Body, 'Date')", 'casts to Date, which names no time zone'],
    [
      'timezone()',
      'calls timezone(), which a materialized view evaluates in the inserting session',
    ],
    [
      "getSetting('session_timezone')",
      'calls getSetting(), which a materialized view evaluates in the inserting session',
    ],
    [
      'currentUser()',
      'calls currentUser(), which a materialized view evaluates in the inserting session',
    ],
  ])('refuses %s', (sql, reason) => {
    expect(sessionDependence(sql, 'a materialized view')).toContain(reason);
  });

  it('checks calendar fields using the SQL of referenced scalars', () => {
    const scalars = new Map(
      Object.entries({
        Shifted: 'Timestamp + 1',
        Hourly: "toStartOfHour(Timestamp, 'UTC')",
        Timestamp: "toTimeZone(Timestamp, 'UTC')",
        Seen: 'toStartOfHour(Seen)',
      }).map(([name, sql]) => [name, parseExpression(sql)]),
    );
    const check = (sql: string, own: string | null = null) =>
      sessionDependenceOf(parseExpression(sql), scalars, own, 'a materialized view');
    expect({
      shifted: check('toHour(Shifted)'),
      hourly: check('toHour(Hourly)'),
      shadowing: check('toHour(Timestamp)'),
      shadowed: check('toHour(Seen)'),
      ownColumn: check("toHour(Seen, 'UTC') + toHour(Seen)", 'Seen'),
    }).toEqual({
      shifted:
        'calls toHour without a time zone argument; a materialized view evaluates it in the time zone of the inserting session',
      hourly: undefined,
      shadowing: undefined,
      shadowed:
        'calls toHour without a time zone argument; a materialized view evaluates it in the time zone of the inserting session',
      ownColumn: undefined,
    });
  });
});
