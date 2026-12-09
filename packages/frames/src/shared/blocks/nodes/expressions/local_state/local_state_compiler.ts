import isEqual from 'lodash-es/isEqual.js';
import { of, type BehaviorSubject } from 'rxjs';
import type { ExprLocalStateInput } from '@noemata/frames-schema/blocks/nodes/expressions/local_state/local_state_schema.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import {
  readStateEnvironment,
  type LocalStateMedium,
} from '../../../runtime/state/state_environment.ts';
import {
  ProjectedState,
  type StateProjection,
} from '../../../runtime/state/use_projected_state.ts';
import { LatestValue } from '../../../util/latest_value.ts';

/** Marks a key as absent in storage (distinct from a stored `null`). */
const ABSENT = Symbol('ABSENT');

/**
 * Projects a writable value onto `localStorage`. A `key` stores a separate
 * value per frame as `frame/<frameId>:<key>`; an `id` stores one value shared
 * by every frame as `id/<id>`. An optional `schema` validates values read from
 * storage.
 *
 * The frame comes from `env.context`, so state declared in the `extend` of a
 * `@block/context` that borrows a frame keys off that frame rather than the
 * enclosing one. With no frame in scope a `key` stays unscoped.
 *
 * `output$` remains the same subject for the instance's lifetime. Changing the
 * input key or frame state key rebinds the subject to the corresponding
 * storage value. `next` suspends while the frame runtime or `defaults` has no
 * value; see {@link ProjectedState.update}.
 */
class LocalStateExpression extends ExpressionInstance<ExprLocalStateInput, unknown> {
  private readonly state: ProjectedState;
  private readonly frameRuntime: LatestValue<FrameRuntime | undefined>;
  private input: ExprLocalStateInput | null = null;
  private projection: LocalProjection | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.state = new ProjectedState(env);
    this.frameRuntime = new LatestValue<FrameRuntime | undefined>(this.onFrameRuntime);
    this.frameRuntime.observe(
      env.context.has(FrameRuntimeContext)
        ? env.context.value$(FrameRuntimeContext)
        : of(undefined),
    );
  }

  get output$(): BehaviorSubject<unknown> {
    return this.state.subject;
  }

  next(input: ExprLocalStateInput): void {
    if (input === this.input) {
      return;
    }
    const projection = this.projectionFor(input, this.frameRuntime.read());
    this.state.update(input.defaults, input.schema, projection);
    this.projection = projection;
    this.input = input;
  }

  dispose(): void {
    this.frameRuntime.dispose();
    this.state.dispose();
  }

  /** The projection onto the storage key of `input` under `frameRuntime`, reusing the current one when it matches. */
  private projectionFor(
    input: ExprLocalStateInput,
    frameRuntime: FrameRuntime | undefined,
  ): LocalProjection {
    const key = storageKey(input, frameRuntime?.frame.stateKey);
    const { localState } = readStateEnvironment(this.env.context);
    const current = this.projection;
    return current !== null && current.key === key && current.localState === localState
      ? current
      : new LocalProjection(key, localState);
  }

  private readonly onFrameRuntime = (frameRuntime: FrameRuntime | undefined): void => {
    const input = this.input;
    if (input === null) {
      return;
    }
    const projection = this.projectionFor(input, frameRuntime);
    this.state.rebind(projection);
    this.projection = projection;
  };
}

/**
 * Returns the storage key for `input`. An `id` uses `id/<id>` in every frame.
 * A `key` uses `frame/<frameId>:<key>` when a frame is in scope and remains
 * unscoped otherwise.
 */
function storageKey(input: ExprLocalStateInput, frameId: string | undefined): string {
  if ('id' in input) {
    return `id/${input.id}`;
  }
  return frameId ? `frame/${frameId}:${input.key}` : input.key;
}

/** One storage key of an `@expr/local_state` binding. */
class LocalProjection implements StateProjection {
  readonly key: string;
  readonly localState: LocalStateMedium;

  constructor(key: string, localState: LocalStateMedium) {
    this.key = key;
    this.localState = localState;
  }

  read(): unknown {
    const value = this.localState.get<unknown>(this.key, () => ABSENT);
    return value === ABSENT ? undefined : value;
  }

  write(value: unknown): void {
    const current = this.localState.get<unknown>(this.key, () => ABSENT);
    if (value === undefined) {
      if (current !== ABSENT) {
        this.localState.remove(this.key);
      }
    } else if (!isEqual(current, value)) {
      this.localState.set(this.key, value);
    }
  }

  subscribe(onChange: () => void): () => void {
    return this.localState.subscribe(this.key, onChange);
  }
}

export default LocalStateExpression;
