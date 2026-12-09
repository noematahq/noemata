import { it } from 'vitest';

it('passes and leaves a rejected promise', () => {
  void Promise.reject(new Error('rejected after the test'));
});
