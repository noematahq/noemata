import { afterAll, describe, it } from 'vitest';

describe('teardown', () => {
  afterAll(() => {
    throw new TypeError('describe afterAll failed');
  });

  it('passes before the hook fails', () => {});
});
