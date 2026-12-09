import type { Keys } from '@noemata/std-types/keys.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { BLOCK_CONTEXT } from '@noemata/frames/shared/blocks/runtime/node.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { createBlockRegistry } from '../../registry/create_block_registry.ts';
import {
  createExpressionRegistry,
  LAZY_EXPRESSION_TYPES,
} from '../../registry/create_expression_registry.ts';
import type { FrameResolver, PageRuntime } from '../../../db/frame_resolver.ts';
import type { Engine } from '../../runtime/engine.ts';
import type { ExpressionInstanceClass } from '../../runtime/expressions/expression_instance.ts';
import type { Reducer } from '../../runtime/reducer.ts';
import type { Snapshot, SnapshotNode } from '../../runtime/snapshot.ts';
import { createSeededEngine } from './seed_root_frame_runtime.ts';
import { createMockFrameRuntime } from './create_mock_db_runtime.ts';

/**
 * Shared utility for configuring an `Engine` instance with standard
 * blocks and expressions for testing.
 */
export async function createTestEngine(
  extraBlocks?: Record<string, Reducer>,
  extraExpressions?: Record<string, ExpressionInstanceClass>,
  onError?: (error: any) => void,
  dbRuntime?: PageRuntime,
  frameResolver?: FrameResolver,
): Promise<Engine> {
  const blockRegistry = createBlockRegistry();
  const expressionRegistry = createExpressionRegistry();

  // Blocks and expressions both lazy-load on first render via suspension and
  // are awaited by `waitUntilSettled`, so tests need no eager preload to be
  // correct — each test pays only for what it actually renders. We preload
  // exactly two things, for determinism a few engine-internals tests assert on:
  //   1. the root `@block/context` wrapper the engine renders around every
  //      tree, so the first render doesn't suspend on the root itself;
  //   2. the preloadable expression chunk. File-backed expression compilers
  //      keep their production lazy-loading behavior in tests.
  // Every other block — including the separately-chunked ones like
  // `@block/table` and `@block/plot` — lazy-loads only when a test renders it.
  await Promise.all([
    blockRegistry.get(BLOCK_CONTEXT),
    expressionRegistry.preload(
      expressionRegistry.types().filter((type) => !LAZY_EXPRESSION_TYPES.has(type)),
    ),
  ]);

  if (extraBlocks) {
    for (const [key, reducer] of Object.entries(extraBlocks)) {
      if (blockRegistry.has(key)) blockRegistry.unregister(key);
      blockRegistry.register(key, async () => () => reducer);
      await blockRegistry.get(key);
    }
  }

  if (extraExpressions) {
    for (const [key, compiler] of Object.entries(extraExpressions)) {
      if (expressionRegistry.has(key)) expressionRegistry.unregister(key);
      expressionRegistry.register(key, async () => () => compiler);
      await expressionRegistry.get(key);
    }
  }

  const runtime = dbRuntime ?? createMockFrameRuntime();

  return createSeededEngine(
    runtime,
    { reducer: blockRegistry, compiler: expressionRegistry },
    {
      frameResolver,
      // Default to silent: error-path tests assert on `snapshot.*.error`, so
      // logging every recorded node error just dumps stack traces into the
      // suite output. Pass `onError` explicitly when debugging an unexpected
      // engine error.
      onError,
    },
  );
}

/** Distributed keyof — extracts all keys from all members of a union. */
type KnownBlockKey = Block extends infer B ? Keys<B> : never;

/**
 * Recursively relax a Block type: replace any `AbstractBlock`-extending
 * positions with `AbstractBlock` so unknown nested blocks are accepted.
 */
type DeepRelax<T> = T extends AbstractBlock
  ? AbstractBlock
  : T extends readonly (infer U)[]
    ? DeepRelax<U>[]
    : T extends object
      ? { [K in keyof T]: DeepRelax<T[K]> }
      : T;

/**
 * If `T` has a key that is a known Block member key, require the
 * value to match that Block member's input type (with nested block
 * positions relaxed to accept `AbstractBlock`). Unknown keys pass
 * through to `AbstractBlock`.
 */
type StrictBlock<T> =
  T extends Record<infer K, unknown>
    ? K extends KnownBlockKey
      ? DeepRelax<Extract<Block, Record<K, unknown>>>
      : AbstractBlock
    : AbstractBlock;

export async function renderAndSettle<T extends AbstractBlock>(
  engine: Engine,
  block: T & StrictBlock<T>,
) {
  engine.render(block);
  await engine.waitUntilSettled();
  return engine.buildSnapshot();
}

/**
 * Unwrap a block's `@element/inspectable` boundary, returning the element it
 * wraps. For a viz block the result is the panel's body, the bare viz element;
 * for a control it is the control's element. A no-op for any other node.
 */
export function unwrapBoundary(node: SnapshotNode): SnapshotNode {
  if (node.type !== '@element/inspectable') {
    return node;
  }
  // The boundary wraps DEFERRED work, so step through it either way: to the
  // wrapped element when the work resolved, and otherwise to the node holding
  // the error or the suspension. The boundary itself never carries either, so
  // stopping here would hide what a test asserts.
  const child = node.props?.children as SnapshotNode | undefined;
  if (child?.type === '@element/panel') {
    return (child.props!.children as { body: SnapshotNode }).body;
  }
  return child ?? node;
}

/** Build the engine's snapshot re-rooted with {@link unwrapBoundary}. */
export function buildUnwrappedSnapshot(engine: Engine): Snapshot {
  const snapshot = engine.buildSnapshot();
  return snapshot.root ? { ...snapshot, root: unwrapBoundary(snapshot.root) } : snapshot;
}

/**
 * Render a block and return the snapshot re-rooted with {@link unwrapBoundary},
 * so a viz or control reducer test asserts on the bare element.
 */
export async function renderUnwrappedAndSettle<T extends AbstractBlock>(
  engine: Engine,
  block: T & StrictBlock<T>,
): Promise<Snapshot> {
  await renderAndSettle(engine, block);
  return buildUnwrappedSnapshot(engine);
}

export { serializeSnapshot } from './snapshot_serializer.ts';
