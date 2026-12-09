import { setTimeout as sleep } from 'node:timers/promises';
import { it } from 'vitest';

it('passes before the bail', () => {});

it('waits past the bail', async () => {
  await sleep(1000);
});

it('never runs after the bail', () => {});
