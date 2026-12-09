import { expect, test } from 'vitest';
import {
  DEFAULT_CONFIG,
  DEFAULT_MIX,
  formatMix,
  parseFleetConfig,
  parseMix,
  parseWorkflowCounts,
  positiveInteger,
} from './config.ts';

test('workflow counts are distinct, ascending positive integers', () => {
  expect(parseWorkflowCounts('6000, 100,1000,100')).toEqual([100, 1000, 6000]);
  expect(() => parseWorkflowCounts('100,0')).toThrow('Invalid workflow count "0"');
  expect(() => parseWorkflowCounts('1.5')).toThrow('Invalid workflow count "1.5"');
  expect(() => parseWorkflowCounts('')).toThrow('Invalid workflow count ""');
});

test('a mix gives omitted kinds weight 0 and rejects invalid entries', () => {
  expect(parseMix('threshold:3, burn_rate:0.5')).toEqual({
    threshold: 3,
    threshold_ungrouped: 0,
    changes: 0,
    appears: 0,
    burn_rate: 0.5,
  });
  expect(() => parseMix('seen:1')).toThrow('Unknown workflow kind "seen"');
  expect(() => parseMix('threshold:1,threshold:2')).toThrow('appears twice');
  expect(() => parseMix('threshold')).toThrow('Invalid weight in "threshold"');
  expect(() => parseMix('threshold:-1')).toThrow('Invalid weight');
  expect(() => parseMix('threshold:1:2')).toThrow('Invalid weight');
  expect(() => parseMix('threshold:0')).toThrow('at least one positive weight');
});

test('a formatted mix parses back to the same weights', () => {
  expect(formatMix(DEFAULT_MIX)).toBe(
    'threshold:5,threshold_ungrouped:2,changes:1,appears:1,burn_rate:1',
  );
  expect(parseMix(formatMix(DEFAULT_MIX))).toEqual(DEFAULT_MIX);
  expect(formatMix(parseMix('changes:2'))).toBe('changes:2');
});

test('positive integer options name the option in the error', () => {
  expect(positiveInteger('frames', '8')).toBe(8);
  expect(() => positiveInteger('frames', '0')).toThrow('--frames must be a positive integer');
});

test('a configuration without groupings has the default groupings', () => {
  const { groupings: _groupings, ...recorded } = DEFAULT_CONFIG;
  expect(parseFleetConfig(JSON.stringify(recorded))).toEqual(DEFAULT_CONFIG);
  expect(parseFleetConfig(JSON.stringify({ ...DEFAULT_CONFIG, groupings: 40 })).groupings).toBe(40);
});
