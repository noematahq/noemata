import { useEffect, useMemo } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { createSeededEngine } from '@noemata/frames/shared/blocks/nodes/testing/seed_root_frame_runtime.ts';
import { createBlockRegistry } from '@noemata/frames/shared/blocks/registry/create_block_registry.ts';
import { createExpressionRegistry } from '@noemata/frames/shared/blocks/registry/create_expression_registry.ts';
import type { Reducer } from '@noemata/frames/shared/blocks/runtime/reducer.ts';
import { componentRegistry } from '../frame_registries.ts';
import { RuntimeRenderer } from './runtime_renderer.tsx';

/**
 * Creates an engine using the standard block/expression registries,
 * then overlays custom reducers on top for story-specific blocks.
 */
function useStoryEngine(customReducers: Record<string, Reducer>, block: AbstractBlock) {
  const engine = useMemo(() => {
    const blockRegistry = createBlockRegistry();
    const expressionRegistry = createExpressionRegistry();

    // Overlay custom reducers (override if already registered)
    for (const [type, reducer] of Object.entries(customReducers)) {
      if (blockRegistry.has(type)) {
        blockRegistry.unregister(type);
      }
      blockRegistry.register(type, async () => () => reducer);
    }

    const runtime = createMockFrameRuntime();
    return createSeededEngine(runtime, {
      reducer: blockRegistry,
      compiler: expressionRegistry,
    });
  }, [customReducers]);

  useEffect(() => {
    engine.render(block);
  }, [engine, block]);

  useEffect(() => {
    return () => {
      engine.dispose();
    };
  }, [engine]);

  return engine;
}

function RendererStory({
  reducers,
  block,
}: {
  reducers: Record<string, Reducer>;
  block: AbstractBlock;
}) {
  const engine = useStoryEngine(reducers, block);
  return <RuntimeRenderer engine={engine} registry={componentRegistry} />;
}

/**
 * Story component with a never-resolving lazy loader to demonstrate
 * engine-level suspension. The `@block/pending` reducer is registered
 * with a loader that never resolves, so the engine marks it as suspended.
 */
function SuspendedStory() {
  const engine = useMemo(() => {
    const blockRegistry = createBlockRegistry();
    const expressionRegistry = createExpressionRegistry();

    // Register a block type with a loader that never resolves
    blockRegistry.register('@block/pending', () => new Promise<() => Reducer>(() => {}));

    const runtime = createMockFrameRuntime();
    return createSeededEngine(runtime, {
      reducer: blockRegistry,
      compiler: expressionRegistry,
    });
  }, []);

  useEffect(() => {
    engine.render({
      '@block/stack': {
        direction: 'column',
        items: [
          { '@block/text': 'Rendered text above the pending block' },
          { '@block/pending': {} },
          { '@block/text': 'Rendered text below the pending block' },
        ],
      },
    });
  }, [engine]);

  useEffect(() => {
    return () => {
      engine.dispose();
    };
  }, [engine]);

  return <RuntimeRenderer engine={engine} registry={componentRegistry} />;
}

const meta = preview.meta({
  title: '@renderer/states',
  component: RendererStory,
  parameters: { layout: 'centered' },
});

const throwingReducer: Reducer = {
  reduce() {
    throw new Error('Reducer exploded: this block failed to resolve');
  },
};

export const EngineError = meta.story({
  name: 'Engine error',
  render: () => (
    <RendererStory
      reducers={{
        '@block/broken': throwingReducer,
      }}
      block={{ '@block/broken': {} }}
    />
  ),
});

export const ErrorInChild = meta.story({
  name: 'Error in child',
  render: () => (
    <RendererStory
      reducers={{
        '@block/broken': throwingReducer,
      }}
      block={{
        '@block/stack': {
          direction: 'column',
          items: [
            { '@block/text': 'This text renders fine' },
            { '@block/broken': {} },
            { '@block/text': 'This text also renders fine' },
          ],
        },
      }}
    />
  ),
});

export const Suspended = meta.story({
  name: 'Suspended block',
  render: () => <SuspendedStory />,
});
