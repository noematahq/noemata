import type { AbstractElement, AbstractNode } from '@noemata/frames/shared/blocks/runtime/node.ts';
import type { BlockRuntimeZone } from '../zone/zone.ts';
import { Hooks } from '../hooks/hooks.ts';
import type { ReadableContext } from '../context/readable_context.ts';
import { ContextReadLedger } from '../context/context_read_ledger.ts';
import { zoneRevalidationDependent } from '../zone/zone_revalidation_dependent.ts';
import type { RuntimeError } from '../engine_errors.ts';
import type { UpdateBatch } from '../expressions/update_batch.ts';
import type { AbstractNodeChildren } from '../normalize_children.ts';

export interface NodeInstanceIdentity {
  id: string;
  parentId: string | null;
  type: string;
}

export interface NodeInstanceRuntime {
  context: ReadableContext;
  zone: BlockRuntimeZone;
  hooks: Hooks;
}

export interface NodeInstanceOutput {
  /** The element for this node. Set on ElementNodeInstances; null on BlockNodeInstances. */
  element: AbstractElement | null;
  /** Original children shape. */
  children: AbstractNodeChildren | null;
  /** Key → nodeId map for reconciliation. */
  childIds: Map<string, string>;
}

export interface NodeInstanceState {
  error: RuntimeError | null;
  suspended: boolean;
  dirty: boolean;
  hasDirtyDescendants: boolean;
  version: number;
  renderCount: number;
}

/**
 * Abstract base for all runtime node instances.
 *
 * - **BlockNodeInstance**: stateful, has its own zone + hooks + context. Created for `@block/...` types.
 * - **ElementNodeInstance**: lightweight, inherits runtime from parent block. Created for `@element/...` types.
 */
export abstract class NodeInstance {
  readonly identity: NodeInstanceIdentity;
  output: NodeInstanceOutput;
  state: NodeInstanceState;
  node: AbstractNode | null = null;
  input: Record<string, unknown> | null = null;

  abstract readonly runtime: NodeInstanceRuntime;
  abstract dispose(): void;

  constructor(options: { id: string; parentId: string | null; type: string }) {
    this.identity = {
      id: options.id,
      parentId: options.parentId,
      type: options.type,
    };

    this.output = {
      element: null,
      children: null,
      childIds: new Map(),
    };

    this.state = {
      error: null,
      suspended: false,
      dirty: true,
      hasDirtyDescendants: false,
      version: 0,
      renderCount: 0,
    };
  }

  markDirty(): void {
    this.state.dirty = true;
  }
}

/**
 * A BlockNodeInstance has its own zone, hooks, and context.
 * Created for `@block/...` types. Reducers run against its hooks.
 */
export class BlockNodeInstance extends NodeInstance {
  readonly runtime: NodeInstanceRuntime;

  /**
   * Context keys this node has read, recorded by the {@link RecordingContext}
   * its hooks (and thereby its expression instances) read through. Reads of
   * declared `extend` entries also make this node's zone wait on their
   * re-executions.
   * `runtime.context` stays unwrapped so engine-internal peeks
   * (e.g. source-document resolution) don't pollute the ledger.
   */
  readonly contextReads: ContextReadLedger;

  constructor(options: {
    id: string;
    parentId: string | null;
    type: string;
    zone: BlockRuntimeZone;
    context: ReadableContext;
    /** The update batch of the engine's blocks. */
    batch: UpdateBatch;
  }) {
    super(options);

    this.contextReads = new ContextReadLedger({
      dependent: zoneRevalidationDependent(options.zone),
    });
    this.runtime = {
      context: options.context,
      zone: options.zone,
      hooks: new Hooks({
        id: options.id,
        zone: options.zone,
        context: this.contextReads.recording(options.context),
        batch: options.batch,
      }),
    };
  }

  dispose(): void {
    this.runtime.hooks.dispose();
    this.runtime.zone.dispose();
    this.contextReads.dispose();
  }
}

/**
 * An ElementNodeInstance is lightweight — it inherits its runtime from the
 * owning BlockNodeInstance. No hooks, no zone allocation. Created for
 * `@element/...` types returned by reducers.
 */
export class ElementNodeInstance extends NodeInstance {
  private readonly parentBlockRuntime: NodeInstanceRuntime;

  get runtime(): NodeInstanceRuntime {
    return this.parentBlockRuntime;
  }

  constructor(options: {
    id: string;
    parentId: string | null;
    type: string;
    parentBlockRuntime: NodeInstanceRuntime;
  }) {
    super(options);
    this.parentBlockRuntime = options.parentBlockRuntime;
  }

  dispose(): void {
    // No-op — ElementNodeInstance owns no resources.
  }
}
