import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';

/**
 * A Node is any JSON descriptor keyed by `@block/<type>` or `@element/<type>`.
 * This is the abstract data representation — distinct from runtime NodeInstances.
 */
export type AbstractNode = AbstractBlock | AbstractElement;

export type AbstractElement = Record<`@element/${string}`, unknown>;

export type NodeKind = 'block' | 'element';

/** Built-in fragment block type. Passes children through without producing a UI element. */
export const BLOCK_FRAGMENT = '@block/fragment';

/** Built-in context block type. Creates a child context for its descendants. */
export const BLOCK_CONTEXT = '@block/context';

/** Internal block mounted by an activator to evaluate an action triggerable. */
export const BLOCK_ACTION = '@block/action';

/** Built-in element that tells the engine "don't traverse my children for blocks." */
export const ELEMENT_STATIC = '@element/static';

/** Built-in element that groups children without producing a visible node. */
export const ELEMENT_FRAGMENT = '@element/fragment';

/**
 * Built-in block the engine synthesizes for a `DeferredNode` found in a children
 * position. `normalizeChildren` wraps the thunk in one so it flows through the
 * ordinary node pipeline, and the engine runs it in place of a registry lookup.
 *
 * Parenthesized so it cannot collide with a registered block: authored types are
 * bare identifiers, and the engine short-circuits this name before consulting
 * the registry — a bare name would silently hijack whatever is registered under
 * it, which `@block/lazy` (a real authored block) shows is not hypothetical.
 *
 * Its single prop is the thunk, so its props compare unequal whenever the
 * emitter produces a fresh closure — a shallow comparison reads as "the emitter
 * re-cycled", never "these inputs changed". An emitter that re-cycles only on
 * its own props changing keeps the ordinary retry semantics, since the errored
 * node would have remounted on that change anyway. An emitter that re-cycles
 * from its OWN hooks with unchanged props does not: it hands over a new closure
 * each time and remounts the errored node, re-running the failed work per
 * invalidation. Keep the emitter's synchronous part free of subscribing hooks —
 * the same discipline that keeps it from throwing.
 */
export const BLOCK_DEFERRED = '@block/(deferred)';

/** Inspect-boundary element; the renderer injects its engine `nodeId`. */
export const ELEMENT_INSPECTABLE = '@element/inspectable';

/** Parse any AbstractNode into its kind, type, and props. */
export function parseNode(node: AbstractNode): {
  kind: NodeKind;
  type: string;
  props: Record<string, unknown>;
} {
  const keys = Object.keys(node);
  if (keys.length !== 1) {
    throw new Error(
      `Invalid node: expected exactly one @block/ or @element/ key, got ${keys.length} (${keys.join(', ')})`,
    );
  }

  const type = keys[0];
  if (type.startsWith('@block/')) {
    return {
      kind: 'block',
      type,
      props: (node as AbstractBlock)[type as keyof AbstractBlock] as Record<string, unknown>,
    };
  }
  if (type.startsWith('@element/')) {
    return {
      kind: 'element',
      type,
      props: (node as AbstractElement)[type as keyof AbstractElement] as Record<string, unknown>,
    };
  }

  throw new Error(`Invalid node key: "${type}" does not start with "@block/" or "@element/"`);
}

/** Check if a value is an AbstractNode (block or element). */
export function isNode(value: unknown): value is AbstractNode {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length === 1 && (keys[0].startsWith('@block/') || keys[0].startsWith('@element/'));
}

/** Parse an AbstractBlock into its type and props. */
export function parseBlock(block: AbstractBlock): { type: string; props: Record<string, unknown> } {
  const { kind, type, props } = parseNode(block);
  if (kind !== 'block') {
    throw new Error(`Expected a block, got ${kind}: "${type}"`);
  }
  return { type, props };
}

/** Parse an AbstractElement into its type and props. */
export function parseElement(element: AbstractElement): {
  type: string;
  props: Record<string, unknown>;
} {
  const { kind, type, props } = parseNode(element);
  if (kind !== 'element') {
    throw new Error(`Expected an element, got ${kind}: "${type}"`);
  }
  return { type, props };
}

/** Check if a value is an AbstractBlock. */
export function isBlock(value: unknown): value is AbstractBlock {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0].startsWith('@block/');
}

/** Check if a value is an AbstractElement. */
export function isElement(value: unknown): value is AbstractElement {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0].startsWith('@element/');
}
