import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it } from 'vitest';

it('fails while the other module waits', async () => {
  await sleep(200);
  expect(1).toBe(2);
});
