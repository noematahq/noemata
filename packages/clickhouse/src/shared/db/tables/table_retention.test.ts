import { expect, it } from 'vitest';
import {
  catalogRetentionRules,
  renderRetention,
  retentionRules,
  sameRetention,
} from './table_retention.ts';

it('renders a retention with the longest unit that divides it', () => {
  const rendered = (column: string, keep: string) =>
    renderRetention(retentionRules({ column, keep }));
  expect({
    days: rendered('Timestamp', '7d'),
    hoursAsDays: rendered('Timestamp', '168h'),
    hours: rendered('Timestamp', '36h'),
    minutes: rendered('Timestamp', '90m'),
    seconds: rendered('Events.Time', '45s'),
  }).toEqual({
    days: 'toDateTime(Timestamp) + toIntervalDay(7)',
    hoursAsDays: 'toDateTime(Timestamp) + toIntervalDay(7)',
    hours: 'toDateTime(Timestamp) + toIntervalHour(36)',
    minutes: 'toDateTime(Timestamp) + toIntervalMinute(90)',
    seconds: 'toDateTime(`Events.Time`) + toIntervalSecond(45)',
  });
});

it('reads the catalog forms of one rule and no other clause', () => {
  expect({
    exporter: catalogRetentionRules('toDateTime(Timestamp) + toIntervalDay(7)'),
    hours: catalogRetentionRules('toDateTime(Timestamp) + toIntervalHour(168)'),
    bare: catalogRetentionRules('t + toIntervalWeek(1)'),
    quoted: catalogRetentionRules('toDateTime(`Events.Time`) + toIntervalSecond(45)'),
    months: catalogRetentionRules('d + toIntervalMonth(1)'),
    conditional: catalogRetentionRules(
      "toDateTime(Timestamp) + toIntervalDay(if(ServiceName = 'claude-code', 30, 7))",
    ),
    filtered: catalogRetentionRules('t + toIntervalDay(7) WHERE v = 1'),
    several: catalogRetentionRules('t + toIntervalDay(7), t + toIntervalDay(30) WHERE v = 1'),
  }).toEqual({
    exporter: [{ column: 'Timestamp', keepSeconds: 604_800 }],
    hours: [{ column: 'Timestamp', keepSeconds: 604_800 }],
    bare: [{ column: 't', keepSeconds: 604_800 }],
    quoted: [{ column: 'Events.Time', keepSeconds: 45 }],
    months: null,
    conditional: null,
    filtered: null,
    several: null,
  });
});

it('compares rules by column and duration', () => {
  const declared = retentionRules({ column: 'Timestamp', keep: '7d' });
  expect({
    hours: sameRetention(
      declared,
      catalogRetentionRules('toDateTime(Timestamp) + toIntervalHour(168)')!,
    ),
    longer: sameRetention(
      declared,
      catalogRetentionRules('toDateTime(Timestamp) + toIntervalDay(30)')!,
    ),
    otherColumn: sameRetention(declared, catalogRetentionRules('Started + toIntervalDay(7)')!),
  }).toEqual({ hours: true, longer: false, otherColumn: false });
});
