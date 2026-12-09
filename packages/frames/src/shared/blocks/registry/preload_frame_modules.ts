import type { UsedFragmentTypes } from '../../document/fragment_types.ts';
import type { ExpressionInstanceClass } from '../runtime/expressions/expression_instance.ts';
import type { Reducer } from '../runtime/reducer.ts';
import type { Registry } from '../runtime/registry.ts';
import { LAZY_EXPRESSION_TYPES } from './create_expression_registry.ts';

const BLOCK_PREFIX = '@block/';
const ELEMENT_PREFIX = '@element/';

/**
 * Extra modules a block pulls in that the `@block/<x>` → `@element/<x>`
 * naming convention doesn't reach — because the block's reducer *emits other
 * blocks* (which have their own code-split reducers and components) or renders
 * an element whose name differs from the block's.
 *
 * Entries are resolved recursively:
 * - an `@block/...` entry is an emitted block — its reducer is preloaded and
 *   it is expanded again (its own override, or its naming-convention element);
 * - an `@element/...` entry is a component, preloaded directly.
 *
 * An override replaces the naming convention for that block, so it must list
 * every lazy module the block pulls in. Core blocks and components are always
 * preloaded, so overrides list only lazy types.
 *
 * e.g. `@block/query_bar` reduces to a row of `@block/filter_bar` +
 * `@block/timerange` — both code-split and never authored directly — so they
 * must be pulled in explicitly and then resolved to their components.
 */
const PRELOAD_OVERRIDES: Record<string, readonly string[]> = {
  // stat emits @block/plot for its sparkline and renders an @element/stat.
  // Listing the emitted *blocks* pulls their code-split reducers (not just the
  // components) into the preload.
  '@block/stat': ['@block/plot', '@element/stat'],
  '@block/query_bar': ['@block/timerange', '@block/filter_bar'],
  // page wraps its body in @block/crosshair; routed tabs render the active
  // route through @block/outlet.
  '@block/page': ['@block/crosshair'],
  '@block/tabs': ['@block/outlet'],
  // waffle emits @block/drawer (click mode) and @block/link (link mode) and
  // renders an @element/waffle; the override replaces the convention, so the
  // element must be listed too.
  '@block/waffle': ['@block/drawer', '@block/link', '@element/waffle'],
};

/** Registries used to load a frame's reducers, compilers, and components. */
export interface FrameModuleRegistries {
  reducer: Registry<Reducer>;
  compiler: Registry<ExpressionInstanceClass>;
  /** Element components; `null` for a headless render, which mounts no components. */
  component: Registry<unknown> | null;
}

/**
 * Loads the modules a frame needs before its first render, so the engine does
 * not suspend while lazy reducers, compilers, and components load.
 *
 * Every frame loads the registries' groups, which hold the core blocks and
 * components. Reducers emit core types that frame authors do not list, such as
 * `@element/inspectable` and `@element/panel`, and loading a group fulfills
 * every member. If a component module has not resolved, its slot suspends and
 * React hides the entire subtree, including the skeleton. React can wait up to
 * 300 ms before showing the subtree again.
 *
 * `usedTypes` includes the frame document and the templates it pulls in (see
 * `FrameStore.resolveView`). The function expands authored `@block/` types
 * through {@link PRELOAD_OVERRIDES} to collect emitted reducers and
 * components. It loads authored expression compilers and leaves file-backed
 * compilers (`LAZY_EXPRESSION_TYPES`) lazy until evaluation.
 *
 * Resolves once every matching module has loaded.
 */
export async function preloadFrameModules(
  usedTypes: UsedFragmentTypes,
  registries: FrameModuleRegistries,
): Promise<void> {
  const { reducer, compiler, component } = registries;
  const blockTypes = new Set<string>();
  const componentTypes = new Set<string>(usedTypes.elements);

  const addComponent = (elementType: string) => {
    if (component?.has(elementType)) {
      componentTypes.add(elementType);
    }
  };

  const expand = (blockType: string): void => {
    if (blockTypes.has(blockType)) {
      return;
    }
    blockTypes.add(blockType);

    const override = PRELOAD_OVERRIDES[blockType];
    if (!override) {
      addComponent(ELEMENT_PREFIX + blockType.slice(BLOCK_PREFIX.length));
      return;
    }
    for (const entry of override) {
      if (entry.startsWith(BLOCK_PREFIX)) {
        expand(entry);
      } else {
        addComponent(entry);
      }
    }
  };

  for (const blockType of usedTypes.blocks) {
    expand(blockType);
  }

  await Promise.all([
    reducer.preloadGroups(),
    reducer.preload(blockTypes),
    compiler.preload([...usedTypes.expressions].filter((type) => !LAZY_EXPRESSION_TYPES.has(type))),
    ...(component === null ? [] : [component.preloadGroups(), component.preload(componentTypes)]),
  ]);
}
