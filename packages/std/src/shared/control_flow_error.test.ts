import { describe, expect, test } from 'vitest';
import { ControlFlowError } from './control_flow_error.ts';

describe('ControlFlowError', () => {
  test('captures no stack frames and leaves the stack trace limit as it was', () => {
    const limit = Error.stackTraceLimit;
    const error = new ControlFlowError('refused');
    expect({
      isError: error instanceof Error,
      message: error.message,
      frames: (error.stack ?? '').split('\n').filter((line) => line.trimStart().startsWith('at ')),
      limit: Error.stackTraceLimit,
    }).toEqual({ isError: true, message: 'refused', frames: [], limit });
    expect((new Error('other').stack ?? '').includes('at ')).toBe(true);
  });
});
