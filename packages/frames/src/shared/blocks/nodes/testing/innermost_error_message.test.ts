import { describe, expect, test } from 'vitest';
import { innermostErrorMessage } from './innermost_error_message.ts';

describe('innermostErrorMessage', () => {
  test('returns the message of the last cause', () => {
    const error = new Error('outer', { cause: new Error('middle', { cause: new Error('inner') }) });
    expect(innermostErrorMessage(error)).toBe('inner');
  });

  test('stops before the first repeated error in a looping chain', () => {
    const self = new Error('self');
    self.cause = self;
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    a.cause = b;
    expect([innermostErrorMessage(self), innermostErrorMessage(a)]).toEqual(['self', 'b']);
  });
});
