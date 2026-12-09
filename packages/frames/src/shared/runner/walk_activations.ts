import type { ActivationRegistry } from '../blocks/runtime/activation_registry.ts';
import type { Engine } from '../blocks/runtime/engine.ts';
import type { RuntimeError } from '../blocks/runtime/engine_errors.ts';
import { waitForSettled } from './wait_for_settled.ts';

/**
 * Maximum number of nested trigger surfaces opened during a walk.
 */
const MAX_ACTIVATION_DEPTH = 3;

/** What one opened surface reported. */
export interface ActivationOutcome {
  /** Readable id of the activator block (declared-id alias plus positional remainder). */
  activator: string;
  /** JSON pointer to the activator in its source document, when resolvable. */
  pointer: string | null;
  /** Whether the engine settled after the surface opened. */
  settled: boolean;
  /** Runtime errors recorded while the surface was open. */
  errors: RuntimeError[];
  /** Still-suspended nodes when the opened surface did not settle. */
  pendingNodes: string[];
}

export interface WalkActivationsOptions {
  engine: Engine;
  registry: ActivationRegistry;
  /** The engine's error sink; errors recorded during a surface's open are sliced from it. */
  errors: RuntimeError[];
  /** Per-open settle budget. */
  timeoutMs: number;
  /** Labels the nodes left suspended, for an outcome that did not settle. */
  pendingNodes: () => string[];
}

/**
 * Opens each registered surface once, depth first, and collects its errors
 * and settle state. Triggers registered while a surface is open are visited
 * before that surface closes. The engine settles after each close before the
 * next surface opens.
 */
export async function walkActivations(
  options: WalkActivationsOptions,
): Promise<ActivationOutcome[]> {
  const { engine, registry, errors, timeoutMs, pendingNodes } = options;
  const outcomes: ActivationOutcome[] = [];
  const visited = new Set<string>();

  const visit = async (candidates: ReadonlySet<string>, depth: number): Promise<void> => {
    for (const entry of registry.list()) {
      if (!candidates.has(entry.id) || visited.has(entry.id)) {
        continue;
      }
      visited.add(entry.id);
      const known = new Set(registry.list().map((registered) => registered.id));
      const errorsBefore = errors.length;
      if (!entry.activate()) {
        continue;
      }
      const settled = await waitForSettled(engine, timeoutMs);
      outcomes.push({
        activator: engine.readableNodeId(entry.nodeId),
        pointer: engine.getNodePointer(entry.nodeId),
        settled,
        errors: errors.slice(errorsBefore),
        pendingNodes: settled ? [] : pendingNodes(),
      });
      if (depth < MAX_ACTIVATION_DEPTH) {
        const nested = new Set(
          registry
            .list()
            .map((registered) => registered.id)
            .filter((id) => !known.has(id)),
        );
        if (nested.size > 0) {
          await visit(nested, depth + 1);
        }
      }
      entry.deactivate();
      await waitForSettled(engine, timeoutMs);
    }
  };

  await visit(new Set(registry.list().map((entry) => entry.id)), 1);
  return outcomes;
}
