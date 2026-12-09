import { beforeAll, it } from 'vitest';

beforeAll(() => {
  throw new RangeError('module beforeAll failed');
});

it('is skipped after the hook fails', () => {});
