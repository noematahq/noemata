import { expect, it } from 'vitest';
import {
  parseWorkflowDuration,
  parseWorkflowOffset,
} from '@noemata/frames-schema/workflows/workflow_duration.ts';

it('parses durations as positive and offsets as non-negative', () => {
  const outcome = (parse: (value: string) => number, value: string) => {
    try {
      return parse(value);
    } catch {
      return 'rejected';
    }
  };
  expect({
    'duration 0s': outcome(parseWorkflowDuration, '0s'),
    'duration 5m': outcome(parseWorkflowDuration, '5m'),
    'offset 0s': outcome(parseWorkflowOffset, '0s'),
    'offset 30s': outcome(parseWorkflowOffset, '30s'),
    'offset -30s': outcome(parseWorkflowOffset, '-30s'),
  }).toEqual({
    'duration 0s': 'rejected',
    'duration 5m': 300_000,
    'offset 0s': 0,
    'offset 30s': 30_000,
    'offset -30s': 'rejected',
  });
});
