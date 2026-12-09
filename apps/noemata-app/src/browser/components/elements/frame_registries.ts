import { createBlockRegistry } from '@noemata/frames/shared/blocks/registry/create_block_registry.ts';
import { createExpressionRegistry } from '@noemata/frames/shared/blocks/registry/create_expression_registry.ts';
import type { FrameModuleRegistries } from '@noemata/frames/shared/blocks/registry/preload_frame_modules.ts';
import { createComponentRegistry } from './create_component_registry.ts';

/**
 * Module-level singleton registries shared across the app.
 *
 * Instantiated once so the lazy-loaded factories are cached process-wide:
 * after the first load, block reducers, expression compilers, and element
 * components resolve synchronously from cache (no repeated Suspense pause).
 * Both the live frame renderer and Storybook render against these same
 * instances, so a preload that warms them benefits the real render path.
 */
export const blockRegistry = createBlockRegistry();
export const expressionRegistry = createExpressionRegistry();
export const componentRegistry = createComponentRegistry();

/** The app registries, as `preloadFrameModules` takes them. */
export const frameModuleRegistries: FrameModuleRegistries = {
  reducer: blockRegistry,
  compiler: expressionRegistry,
  component: componentRegistry,
};
