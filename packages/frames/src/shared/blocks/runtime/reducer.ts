import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { AbstractElement } from '@noemata/frames/shared/blocks/runtime/node.ts';
import type { Context } from './context/context.ts';
import type { AbstractNodeChildren } from './normalize_children.ts';

/**
 * The result of resolving a node — describes what children to
 * traverse and whether it introduces a new context.
 */
export interface NodeResolution {
  children: AbstractNodeChildren | null;
  context?: Context;
}

export type ReducerResult = NodeResolution;

/**
 * Deferred work in a children position: the engine gives it a node of its own
 * and runs it there, so it resolves — and fails — independently of the node
 * that returned it.
 *
 * The point is what the PARENT gets: a reducer that hands back a thunk has
 * nothing left that can throw, so the element it emitted around that thunk is
 * guaranteed to render. That is what lets `@element/inspectable` be a real
 * ancestor of the work it wraps rather than something the work has to survive
 * long enough to produce — the same reason a React error boundary can only
 * catch its children.
 *
 * Runs with its own hooks, zone and context, so it may use any hook, suspend,
 * publish a context, and error in isolation.
 */
export type DeferredNode = () => ReducerResult;

/**
 * A Reducer resolves block props into a `NodeResolution`.
 */
export interface Reducer<P = unknown> {
  reduce(props: P): ReducerResult;
}

/** Block produced an element. Children come from the element's props. */
export function elementResult(element: AbstractElement, context?: Context): NodeResolution {
  return { children: element, context };
}

/** Block delegates to another block (transparent). */
export function delegateResult(block: AbstractBlock): NodeResolution {
  return { children: block };
}

/** Block produces nothing. */
export function nullResult(): NodeResolution {
  return { children: null };
}
