import { Observable, type Subscriber, type TeardownLogic } from 'rxjs';
import type { Table } from '@noemata/table/table.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import {
  isExpressionSource,
  isPromiseLike,
  type MaybePromise,
} from '../../../runtime/expressions/expression_source.ts';
import type { AuthoredStructuredQueryNode } from './authored_structured_query_node.ts';
import { documentQueryNode } from './document_query_definition.ts';
import { QueryPipeline } from './query_pipeline.ts';
import type { StructuredQueryDefinitionType } from './query_definition_node.ts';
import type { QueryDefinitionInputs } from './query_definitions.ts';

/** Marks a run that has not received an input. */
const UNSET: unique symbol = Symbol('unset');

/**
 * Runs the query node of the expression `{ [type]: input }` in a
 * {@link QueryPipeline}. The node is the one that the definition of a document
 * of the frame runtime keeps for the fragment, or a new node when no document
 * defines it (see {@link documentQueryNode}). `output$` follows the runtime of
 * the environment's context while it has subscribers, and stays silent until
 * the context holds a runtime. A different runtime looks the node up again.
 *
 * {@link set} builds the node and throws its authored errors when the context
 * holds a runtime synchronously. Otherwise, a subscription builds the node
 * when it receives the runtime, and reports any authored errors to that
 * subscriber.
 */
export class AuthoredQueryRun<T extends StructuredQueryDefinitionType> {
  readonly output$: Observable<Table>;
  private readonly env: ExpressionEnvironment;
  private readonly type: T;
  private readonly pipeline: QueryPipeline;
  private input: QueryDefinitionInputs[T] | typeof UNSET = UNSET;
  /** The latest runtime read from or received from the context, or `null`. */
  private runtime: FrameRuntime | null = null;
  /** The node looked up for {@link nodeRuntime} and {@link nodeInput}. */
  private node: AuthoredStructuredQueryNode | null = null;
  private nodeRuntime: FrameRuntime | null = null;
  private nodeInput: QueryDefinitionInputs[T] | typeof UNSET = UNSET;

  constructor(env: ExpressionEnvironment, type: T) {
    this.env = env;
    this.type = type;
    this.pipeline = new QueryPipeline(env);
    this.output$ = new Observable<Table>(this.subscribe);
  }

  /**
   * Runs the node for `input` when a runtime is known. Stores `input` after
   * {@link apply} succeeds, so setting it again retries a failed apply.
   *
   * @throws the error of the pipeline's {@link QueryPipeline.set}.
   */
  set(input: QueryDefinitionInputs[T]): void {
    const runtime = this.readRuntime() ?? this.runtime;
    if (runtime !== null) {
      this.apply(runtime, input);
      this.runtime = runtime;
    }
    this.input = input;
  }

  dispose(): void {
    this.pipeline.dispose();
  }

  /**
   * The runtime of the context when the context holds one synchronously, and
   * otherwise `null`. The subscription receives a pending runtime or the
   * error of a failed read.
   */
  private readRuntime(): FrameRuntime | null {
    const context = this.env.context;
    if (!context.has(FrameRuntimeContext)) {
      return null;
    }
    const runtime$ = context.value$(FrameRuntimeContext);
    if (!isExpressionSource(runtime$)) {
      return null;
    }
    let runtime: MaybePromise<FrameRuntime>;
    try {
      runtime = runtime$.evaluate();
    } catch {
      return null;
    }
    if (isPromiseLike(runtime)) {
      // Handled here, so a rejection that no other reader awaits is not reported as unhandled.
      runtime.then(undefined, ignore);
      return null;
    }
    return runtime;
  }

  private apply(runtime: FrameRuntime, input: QueryDefinitionInputs[T]): void {
    let node = this.node;
    if (node === null || runtime !== this.nodeRuntime || input !== this.nodeInput) {
      node = documentQueryNode(runtime.frame, this.type, input);
      this.node = node;
      this.nodeRuntime = runtime;
      this.nodeInput = input;
    }
    this.pipeline.set(node);
  }

  private readonly subscribe = (subscriber: Subscriber<Table>): TeardownLogic => {
    const runtimes = this.env.context.value$(FrameRuntimeContext).subscribe({
      next: (runtime) => {
        this.runtime = runtime;
        const input = this.input;
        if (input === UNSET) {
          return;
        }
        try {
          this.apply(runtime, input);
        } catch (error) {
          subscriber.error(error);
        }
      },
      error: (error: unknown) => subscriber.error(error),
    });
    if (subscriber.closed) {
      runtimes.unsubscribe();
      return undefined;
    }
    const output = this.pipeline.output$.subscribe(subscriber);
    return () => {
      runtimes.unsubscribe();
      output.unsubscribe();
    };
  };
}

function ignore(): void {}
