import { expect, test } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { detectionDefinitionSchema } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { identityInitializationRange, identitySeedRange } from './identity_initialization_range.ts';
import {
  applyDetectionRuntimeSettings,
  detectionRuntimeSettings,
} from './detection_runtime_settings.ts';

test('uses frame duration or the fifteen-minute fallback', () => {
  expect([
    identityInitializationRange(
      undefined,
      { from: 'now-2h', to: 'now-1h' },
      10_000_000,
      86_400_000,
    ),
    identityInitializationRange(undefined, undefined, 10_000_000, 86_400_000),
    identityInitializationRange(undefined, { from: 'now', to: 'now' }, 10_000_000, 86_400_000),
    identityInitializationRange(undefined, { from: 'now', to: 'now-1h' }, 10_000_000, 86_400_000),
  ]).toEqual([3_600_000, 900_000, 900_000, 900_000]);
});

test('accepts shorter/longer widths and explicit whole-horizon evaluation', () => {
  expect([
    identityInitializationRange(
      { max_source_range: '5m' },
      { from: 'now-1h' },
      10_000_000,
      86_400_000,
    ),
    identityInitializationRange(
      { max_source_range: '7d' },
      { from: 'now-1h' },
      10_000_000,
      86_400_000,
    ),
    identityInitializationRange({ batch: false }, { from: 'now-1h' }, 10_000_000, 86_400_000),
  ]).toEqual([300_000, 604_800_000, 86_400_000]);
});

test.each(['appears', 'disappears', 'value_change'] as const)(
  '%s requires an explicit, unambiguous opt-out',
  (kind) => {
    const validator = createValidatorFromSchema(detectionDefinitionSchema);
    const source = {
      from: 'events',
      group_by: 'host',
      ...(kind === 'value_change' ? { value: 'status' } : {}),
    };
    expect(
      [
        { batch: false },
        { max_source_range: '1h' },
        { batch: true },
        { batch: false, max_source_range: '1h' },
      ].map(
        (initialization) => validator.validate({ [kind]: { ...source, initialization } }).valid,
      ),
    ).toEqual([true, true, false, false]);
    const base = { from: 'events', group_by: 'host', initialization: { batch: false as const } };
    const input =
      kind === 'value_change'
        ? { value_change: { ...base, value: 'status' } }
        : kind === 'appears'
          ? { appears: base }
          : { disappears: base };
    const settings = { [kind]: { initialization: { batch: false } } };
    expect(detectionRuntimeSettings(input)).toEqual(settings);
    expect(applyDetectionRuntimeSettings(input, settings)).toEqual(input);
  },
);

test('seeds the full horizon unless the run limits its lookback', () => {
  expect([
    identitySeedRange(10_000_000, 3_600_000, null),
    identitySeedRange(10_000_000, 3_600_000, 900_000),
    identitySeedRange(10_000_000, 600_000, 900_000),
  ]).toEqual([
    { start: 6_400_000, end: 10_000_000 },
    { start: 9_100_000, end: 10_000_000 },
    { start: 9_400_000, end: 10_000_000 },
  ]);
});
