import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { FrameRuntime } from '../../../db/frame_runtime.ts';
import { TEMPLATE_REGISTRY_KEY } from '../../../templates/template_registry.ts';
import { Context } from '../context/context.ts';
import { peekContext, peekContextValue } from '../context/peek_context.ts';
import type { ReadableContext } from '../context/readable_context.ts';
import { COLOR_SCALE_CONTEXT_KEY } from '../color_scale_context.ts';
import { FRAME_RUNTIME_KEY, ROOT_FRAME_KEY } from '../db_runtime_context.ts';
import {
  currentFilters,
  FILTER_CONTEXT_KEY,
  type Filter,
  type FilterAPI,
} from '../filter_context.ts';
import { TIMERANGE_CONTEXT_KEY, TIMERANGE_EVALUATION_CONTEXT_KEY } from '../timerange_context.ts';
import { BlockNodeInstance, type NodeInstance } from '../node_instance/node_instance.ts';
import type { NodeCaptureFrame, NodeCaptureRead, NodeCaptureValue } from './node_capture.ts';

export interface CollectedNodeCaptureReads {
  reads: NodeCaptureRead[];
  frame?: NodeCaptureFrame;
  timerange?: Timerange;
  filters?: Filter[];
}

/**
 * Collects context reads from every block in the subtree rooted at `root`.
 * The result separates values declared inside the subtree from external
 * dependencies and includes the current frame, time range, and filters read
 * from the surrounding context.
 */
/**
 * Keys the engine seeds for its own plumbing, never authored: the copy's host
 * seeds `_rootFrame` and the copy's own `@block/context` re-establishes the
 * others (`_colorScale` a fresh per-frame coordinator), so carrying them
 * across would only pin stale infrastructure. `_colorScale` holds a live API
 * object, so carrying it would also serialize to an empty husk that shadows the
 * destination frame's real coordinator.
 */
function isEngineInfrastructureKey(key: string): boolean {
  return key === TEMPLATE_REGISTRY_KEY || key === ROOT_FRAME_KEY || key === COLOR_SCALE_CONTEXT_KEY;
}

export function collectNodeCaptureReads(options: {
  root: NodeInstance;
  getInstance(nodeId: string): NodeInstance | undefined;
  nodeIdOfContext(context: Context): string | undefined;
}): CollectedNodeCaptureReads {
  const { root, getInstance, nodeIdOfContext } = options;
  const rootId = root.identity.id;

  const merged = new Map<string, NodeCaptureRead>();
  const owners = new Map<string, Context | null>();
  const readers = new Map<string, ReadableContext>();
  // Keys the subtree itself reads (from the walk below), as opposed to keys
  // reached only by chasing a carried expression's dependencies. A directly
  // read key's value is already live, so peeking it replays for free.
  const directlyRead = new Set<string>();
  let frame: NodeCaptureFrame | undefined;
  let timerange: Timerange | undefined;
  let filters: Filter[] | undefined;

  const visit = (instance: NodeInstance): void => {
    if (instance instanceof BlockNodeInstance) {
      for (const key of instance.contextReads.keys()) {
        if (typeof key !== 'string' || isEngineInfrastructureKey(key)) {
          continue;
        }
        // External is terminal (external-wins merge below), so skip the
        // owner resolution — `nodeIdOfContext` scans every registered
        // context — once a key's verdict can no longer change. Reserved
        // keys never enter `merged`, so their branches still run per reader.
        if (merged.get(key)?.scope === 'external') {
          continue;
        }

        const context = instance.runtime.context;
        const owner = context instanceof Context ? context.resolveOwner(key) : null;
        const ownerNodeId = owner ? nodeIdOfContext(owner) : undefined;
        const internal =
          ownerNodeId !== undefined &&
          (ownerNodeId === rootId || ownerNodeId.startsWith(`${rootId}/`));

        if (key === FRAME_RUNTIME_KEY) {
          if (!internal && frame === undefined) {
            const runtime = peekContext<FrameRuntime>(context, key);
            if (runtime) {
              frame = { frameId: runtime.frame.stateKey };
            }
          }
          continue;
        }
        if (key === TIMERANGE_CONTEXT_KEY) {
          if (!internal && timerange === undefined) {
            timerange = peekContext<Timerange>(context, key);
          }
          continue;
        }
        if (key === FILTER_CONTEXT_KEY) {
          if (!internal && filters === undefined) {
            filters = peekFilters(context);
          }
          continue;
        }
        // An engine slot every query reads, with nothing authored behind it —
        // the window it belongs to is already reported as `timerange`.
        if (key === TIMERANGE_EVALUATION_CONTEXT_KEY) {
          continue;
        }

        const scope = internal ? 'internal' : 'external';
        const existing = merged.get(key);
        // External wins: a key resolved both ways (shadowed inside, read
        // from outside elsewhere) still needs the outer slot materialized.
        if (existing && (existing.scope === 'external' || scope === 'internal')) {
          continue;
        }

        merged.set(key, { key, scope, kind: owner?.ownKind(key) ?? 'unknown' });
        owners.set(key, owner);
        readers.set(key, context);
        directlyRead.add(key);
      }
    }

    for (const childId of instance.output.childIds.values()) {
      const child = getInstance(childId);
      if (child) {
        visit(child);
      }
    }
  };

  visit(root);

  // Carry declaring expressions for external crossing edges (binding and
  // computed alike), chasing each carried expression's dependencies into
  // further reads.
  const queue = [...merged.keys()];
  while (queue.length > 0) {
    const key = queue.shift()!;
    const read = merged.get(key)!;
    const owner = owners.get(key);
    if (read.scope !== 'external' || !owner) {
      continue;
    }
    const ownerNodeId = nodeIdOfContext(owner);
    const ownerInstance = ownerNodeId !== undefined ? getInstance(ownerNodeId) : undefined;
    if (!(ownerInstance instanceof BlockNodeInstance)) {
      continue;
    }
    const authored = (ownerInstance.input as { extend?: Record<string, unknown> } | undefined)
      ?.extend?.[key];
    if (!isExpression(authored)) {
      continue;
    }
    try {
      read.expression = structuredClone(authored);
    } catch {
      // A synthesized entry holding non-cloneable runtime values — fall
      // back to materializing the peeked value below.
      continue;
    }

    for (const dep of ownerInstance.contextReads.getEntry(key)?.keys() ?? []) {
      if (typeof dep !== 'string' || isEngineInfrastructureKey(dep)) {
        continue;
      }
      if (dep === FRAME_RUNTIME_KEY) {
        if (frame === undefined) {
          const runtime = peekContext<FrameRuntime>(owner, dep);
          if (runtime) {
            frame = { frameId: runtime.frame.stateKey };
          }
        }
        continue;
      }
      if (dep === TIMERANGE_CONTEXT_KEY) {
        if (timerange === undefined) {
          timerange = peekContext<Timerange>(owner, dep);
        }
        continue;
      }
      if (dep === FILTER_CONTEXT_KEY) {
        if (filters === undefined) {
          filters = peekFilters(owner);
        }
        continue;
      }
      if (dep === TIMERANGE_EVALUATION_CONTEXT_KEY) {
        continue;
      }
      const existing = merged.get(dep);
      if (existing?.scope === 'external') {
        continue;
      }
      // The declaring node sits outside the fragment, so its reads are
      // crossing edges by construction — including a same-named key the
      // fragment shadows internally (external wins, as in the walk).
      const depOwner = owner.resolveOwner(dep);
      merged.set(dep, { key: dep, scope: 'external', kind: depOwner?.ownKind(dep) ?? 'unknown' });
      owners.set(dep, depOwner);
      readers.set(dep, owner);
      queue.push(dep);
    }
  }

  // Peek values once, at the end. A cold computed source — a carried
  // expression's dependency the subtree never reads itself — is the one read
  // left untouched: peeking it would start (then abort) its compiled source,
  // and its carried expression already travels. Bindings and directly-read
  // reads always peek (cheap or already-live).
  for (const read of merged.values()) {
    if (read.scope !== 'external') {
      continue;
    }
    const coldComputed =
      read.kind === 'computed' && read.expression !== undefined && !directlyRead.has(read.key);
    if (!coldComputed) {
      read.value = peekValue(readers.get(read.key)!, read.key);
    }
  }

  const reads = [...merged.values()].sort((a, b) => a.key.localeCompare(b.key));
  return {
    reads,
    ...(frame && { frame }),
    ...(timerange && { timerange }),
    ...(filters && { filters }),
  };
}

/**
 * Peek a read key's current value. Peeking briefly subscribes the source;
 * for a key the subtree actively reads (the normal case) that replays the
 * already-live value without side effects.
 */
function peekValue(context: ReadableContext, key: string): NodeCaptureValue {
  const peeked = peekContextValue(context, key);
  return peeked.emitted ? { available: true, current: peeked.value } : { available: false };
}

/** Returns the current filters from `context`, or an empty list when no filter scope is available. */
function peekFilters(context: ReadableContext): Filter[] {
  const api = peekContext<FilterAPI>(context, FILTER_CONTEXT_KEY);
  return api ? currentFilters(api) : [];
}
