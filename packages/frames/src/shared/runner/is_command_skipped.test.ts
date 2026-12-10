import { describe, expect, it } from 'vitest';
import {
  CommandFailedError,
  CommandRunnerUnavailableError,
} from '../blocks/nodes/expressions/command/command_errors.ts';
import { isCommandSkipped } from './is_command_skipped.ts';

describe('isCommandSkipped', () => {
  const skipped = new CommandRunnerUnavailableError('resource/analyze');

  it('finds the error through cause chains and aggregates', () => {
    expect({
      direct: isCommandSkipped(skipped),
      wrapped: isCommandSkipped(new Error('analysis', { cause: skipped })),
      aggregated: isCommandSkipped(
        new Error('table', { cause: new AggregateError([skipped, skipped]) }),
      ),
    }).toEqual({ direct: true, wrapped: true, aggregated: true });
  });

  it('keeps every other failure', () => {
    const failed = new CommandFailedError({ message: 'exit 1' });
    expect({
      other: isCommandSkipped(failed),
      mixed: isCommandSkipped(new AggregateError([skipped, failed])),
      empty: isCommandSkipped(new AggregateError([])),
      value: isCommandSkipped('this host runs no commands'),
    }).toEqual({ other: false, mixed: false, empty: false, value: false });
  });
});
