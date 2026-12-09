import type { AbstractNode, AbstractElement } from '@noemata/frames/shared/blocks/runtime/node.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import {
  isBlock,
  isElement,
  BLOCK_DEFERRED,
  ELEMENT_STATIC,
} from '@noemata/frames/shared/blocks/runtime/node.ts';
import type { DeferredNode } from './reducer.ts';

/**
 * Normalize children into an ordered map of `[pathKey, block | element]` pairs.
 *
 * Traverses nested arrays and plain objects recursively, extracting
 * `@block/...` and `@element/...` entries at any depth. Path keys
 * use `/` as a separator to encode the nesting position:
 *
 * ```
 * { header: [blockA, blockB], rows: [[blockC]] }
 * → Map([
 *     ['header/0', blockA],
 *     ['header/1', blockB],
 *     ['rows/0/0', blockC],
 *   ])
 * ```
 *
 * Path keys are always positional — the {@link SnapshotBuilder} mirrors
 * this traversal to look up resolved children by path, and the {@link
 * NodeInstanceManager} maps each path key to its (also positional) child
 * node id. A declared `id` is a separate alias onto a node, never a path
 * segment.
 *
 * A function in a children position is a `DeferredNode`: it is wrapped in a
 * synthetic `@block/(deferred)` so it gets a node, and therefore its own hooks,
 * zone, context and error isolation.
 *
 * Skips `@element/static` (opaque — no node created).
 * Returns null when there are no traversable children.
 */
export function normalizeChildren(
  children: AbstractNodeChildren | undefined,
): Map<string, AbstractNode> | null {
  if (children === undefined || children === null) {
    return null;
  }

  const map = new Map<string, AbstractNode>();
  collectNodes(children, '', map);
  return map.size > 0 ? map : null;
}

function collectNodes(value: unknown, prefix: string, map: Map<string, AbstractNode>): void {
  if (isBlock(value) || isTraversableElement(value)) {
    map.set(prefix || '0', value);
    return;
  }

  // Deferred work (a `DeferredNode`) gets a node of its own, so it resolves and
  // fails independently of whatever emitted it.
  if (typeof value === 'function') {
    map.set(prefix || '0', { [BLOCK_DEFERRED]: { render: value } } as AbstractBlock);
    return;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const key = prefix ? `${prefix}/${i}` : String(i);
      collectNodes(value[i], key, map);
    }
    return;
  }

  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const key = prefix ? `${prefix}/${k}` : k;
      collectNodes(v, key, map);
    }
  }
}

/** Check if a value is a non-static element (traversable by the engine). */
function isTraversableElement(value: unknown): value is AbstractElement {
  if (!isElement(value)) {
    return false;
  }
  const key = Object.keys(value)[0];
  return key !== ELEMENT_STATIC;
}

/**
 * Abstract children used by engine internals.
 * Accepts any `@block/...` or `@element/...` structurally.
 */
export type AbstractNodeChildren =
  AbstractChildEntry | AbstractChildEntry[] | Record<string, AbstractChildEntry>;

type AbstractChildEntry = AbstractBlock | AbstractElement | DeferredNode;
