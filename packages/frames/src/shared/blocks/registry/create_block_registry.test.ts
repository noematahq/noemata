import { expect, test } from 'vitest';
import { coreBlockReducers } from './core_block_reducers.ts';
import { createBlockRegistry } from './create_block_registry.ts';

test('loading one core block fulfills every core block', async () => {
  const registry = createBlockRegistry();

  await registry.getAsync('@block/panel');

  const unfulfilled = Object.keys(coreBlockReducers).filter((type) => {
    const load: Promise<unknown> & { status?: string } = registry.getAsync(type);
    return (
      load.status !== 'fulfilled' ||
      registry.get(type) !== coreBlockReducers[type as keyof typeof coreBlockReducers]
    );
  });
  expect(unfulfilled).toEqual([]);
});
