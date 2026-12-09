import type { NodeTelemetryContext } from '@noemata/telemetry';
import { isPromise } from '@noemata/std/is_promise.ts';
import type { ReadableContext } from '../context/readable_context.ts';
import type { Registry } from '../registry.ts';
import type { ExecutionTracker } from './execution_tracker.ts';
import type { ExpressionInstance, ExpressionInstanceClass } from './expression_instance.ts';
import { PendingExpressionInstance } from './pending_expression_instance.ts';
import type { UpdateOwner } from './switched_output.ts';
import type { UpdateBatch } from './update_batch.ts';

/** What an {@link ExpressionInstance} reads from its host. */
export interface ExpressionEnvironment {
  /** The context the instance reads keys from. */
  readonly context: ReadableContext;
  /** The registry {@link create} looks types up in. */
  readonly registry: Registry<ExpressionInstanceClass>;
  /** Receives the executions the instance starts, such as queries and commands. */
  readonly executions: ExecutionTracker;
  /**
   * The telemetry context of the node that hosts the instance. Executions use
   * it when no node telemetry context is active at subscribe time.
   */
  readonly telemetry: NodeTelemetryContext;
  /**
   * The output of the slot that owns the instance, or `null` when no slot
   * owns it. The instance passes this output to each `SwitchedOutput` it
   * creates and uses this environment for child slots, so their updates take
   * part in the owning slot's updates (`SwitchedOutput.update`).
   */
  readonly owner: UpdateOwner | null;
  /**
   * The batch in which slot updates run and stages hold new input values
   * until their inputs have settled. Every environment derived from this one
   * shares it.
   */
  readonly batch: UpdateBatch;
  /**
   * Returns a new instance of `type`. The instance of a type whose module is
   * still loading keeps the latest input and receives it once the module has
   * loaded; its output emits nothing until then.
   *
   * @throws RegistryTypeNotRegisteredError when `type` is not registered.
   */
  create(type: string): ExpressionInstance;
  /** This environment reading from `context`. */
  withContext(context: ReadableContext): ExpressionEnvironment;
  /** This environment with `owner` as {@link owner}. */
  withOwner(owner: UpdateOwner): ExpressionEnvironment;
}

/** Returns an {@link ExpressionEnvironment} with the given members and no owner. */
export function createExpressionEnvironment(options: {
  context: ReadableContext;
  registry: Registry<ExpressionInstanceClass>;
  executions: ExecutionTracker;
  telemetry: NodeTelemetryContext;
  batch: UpdateBatch;
}): ExpressionEnvironment {
  return new Environment(
    options.context,
    options.registry,
    options.executions,
    options.telemetry,
    null,
    options.batch,
  );
}

class Environment implements ExpressionEnvironment {
  readonly context: ReadableContext;
  readonly registry: Registry<ExpressionInstanceClass>;
  readonly executions: ExecutionTracker;
  readonly telemetry: NodeTelemetryContext;
  readonly owner: UpdateOwner | null;
  readonly batch: UpdateBatch;

  constructor(
    context: ReadableContext,
    registry: Registry<ExpressionInstanceClass>,
    executions: ExecutionTracker,
    telemetry: NodeTelemetryContext,
    owner: UpdateOwner | null,
    batch: UpdateBatch,
  ) {
    this.context = context;
    this.registry = registry;
    this.executions = executions;
    this.telemetry = telemetry;
    this.owner = owner;
    this.batch = batch;
  }

  create(type: string): ExpressionInstance {
    const entry = this.registry.get(type);
    return isPromise(entry) ? new PendingExpressionInstance(this, type, entry) : new entry(this);
  }

  withContext(context: ReadableContext): ExpressionEnvironment {
    return context === this.context ? this : this.derive(context, this.owner);
  }

  withOwner(owner: UpdateOwner): ExpressionEnvironment {
    return owner === this.owner ? this : this.derive(this.context, owner);
  }

  /** This environment with `context` and `owner`, sharing every other member. */
  private derive(context: ReadableContext, owner: UpdateOwner | null): Environment {
    return new Environment(
      context,
      this.registry,
      this.executions,
      this.telemetry,
      owner,
      this.batch,
    );
  }
}
