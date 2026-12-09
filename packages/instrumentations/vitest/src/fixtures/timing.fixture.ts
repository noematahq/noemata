import { setTimeout as sleep } from 'node:timers/promises';
import { beforeAll, it } from 'vitest';

await sleep(150);

beforeAll(async () => {
  await sleep(150);
});

it('takes 10 ms', async () => {
  await sleep(10);
});
