import { describe, expect, it } from 'vitest';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { acceptedSide } from './accepted_side.ts';

describe('acceptedSide', () => {
  it('names the side one flag sets, and refuses both', () => {
    expect([
      acceptedSide({ ours: true, theirs: false }),
      acceptedSide({ ours: undefined, theirs: true }),
      acceptedSide({ ours: false, theirs: undefined }),
    ]).toEqual(['ours', 'theirs', null]);
    expect(() => acceptedSide({ ours: true, theirs: true })).toThrow(GracefulExitError);
  });
});
