import { getCurrentHooks } from './hooks_context.ts';

/**
 * Declare a stable, view-unique `id` for the current node. The engine registers
 * it as an alias onto the node's (positional) node id after the reducer
 * resolves, so the node can be addressed and reported by that id — see
 * `engine.getNodeById` / `NodeInstanceManager.readableId`. Pass `undefined` (an
 * unset `id` prop) to declare none.
 *
 * Only *records* the id — validation and uniqueness are enforced by the engine
 * post-reduce, so a duplicate/invalid id surfaces as a node error without
 * resetting the reducer's hooks. Not a cursor hook (no slot), so it is safe to
 * call unconditionally regardless of the surrounding hook order.
 */
export function useDeclaredId(id: string | undefined): void {
  getCurrentHooks().declareId(id);
}
