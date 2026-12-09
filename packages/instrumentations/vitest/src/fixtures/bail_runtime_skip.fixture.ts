import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, it } from 'vitest';

// Keeps the module open until the other module has failed and the run is cancelled.
afterAll(async () => {
  await sleep(600);
});

it('skips itself before the bail', (context) => {
  context.skip();
});

it('passes before the bail', () => {});
