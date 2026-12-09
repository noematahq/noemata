import { expect, test } from 'vitest';
import { isPromise } from '@noemata/std/is_promise.ts';
import type { UsedFragmentTypes } from '../../document/fragment_types.ts';
import { Registry } from '../runtime/registry.ts';
import { createBlockRegistry } from './create_block_registry.ts';
import { createExpressionRegistry } from './create_expression_registry.ts';
import { preloadFrameModules } from './preload_frame_modules.ts';

function usedTypes(types: Partial<Record<keyof UsedFragmentTypes, string[]>>): UsedFragmentTypes {
  return {
    blocks: new Set(types.blocks),
    elements: new Set(types.elements),
    expressions: new Set(types.expressions),
  };
}

/** A component registry over `types`, each loading a placeholder component. */
function componentRegistry(types: string[]): Registry<unknown> {
  const registry = new Registry<unknown>();
  for (const type of types) {
    registry.register(type, async () => () => type);
  }
  return registry;
}

/** The subset of `types` whose `get` returns synchronously. */
function loaded(registry: Registry<unknown>, types: string[]): string[] {
  return types.filter((type) => !isPromise(registry.get(type)));
}

test('loads the authored compilers and leaves the file-backed compilers lazy', async () => {
  const compiler = createExpressionRegistry();

  await preloadFrameModules(usedTypes({ expressions: ['@expr/get', '@expr/from_csv'] }), {
    reducer: createBlockRegistry(),
    compiler,
    component: null,
  });

  expect(
    loaded(compiler, ['@expr/get', '@expr/query', '@expr/from_arrow', '@expr/from_csv']),
  ).toEqual(['@expr/get']);
});

test('loads the reducers and components that authored blocks emit', async () => {
  const reducer = createBlockRegistry();
  const component = componentRegistry([
    '@element/kv',
    '@element/stat',
    '@element/plot',
    '@element/crosshair',
    '@element/outlet',
    '@element/table',
  ]);

  await preloadFrameModules(
    usedTypes({ blocks: ['@block/kv', '@block/stat', '@block/page', '@block/tabs'] }),
    { reducer, compiler: createExpressionRegistry(), component },
  );

  expect({
    reducers: loaded(reducer, [
      '@block/kv',
      '@block/stat',
      '@block/plot',
      '@block/crosshair',
      '@block/outlet',
      '@block/table',
    ]),
    components: loaded(component, component.types()),
  }).toEqual({
    reducers: ['@block/kv', '@block/stat', '@block/plot', '@block/crosshair', '@block/outlet'],
    components: [
      '@element/kv',
      '@element/stat',
      '@element/plot',
      '@element/crosshair',
      '@element/outlet',
    ],
  });
});
