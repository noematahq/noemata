import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import { emptyParameterizedView, type ParameterizedViewNode } from './parameterized_view_node.ts';
import { HOST_FRAME_ID, NO_INVOCATION_VALUES, type ViewInvocationValues } from './view_scope.ts';

/** The parameterized view an invocation binds and the values it binds into it. */
export interface ViewInvocationBody {
  readonly parameterized: ParameterizedViewNode;
  readonly values: ViewInvocationValues;
}

/**
 * A parameterized view bound to the values of one route: what a page, a
 * workflow run, or a lookup plans against. The invocation is the only node a
 * route adds to the parameterized view of its pattern, so every route of one
 * pattern compiles against the same view, relations, and specs, and the plan
 * binds {@link parameters}. The invocation builds no copy of the
 * parameterized view; it keeps only what holds for its own values.
 */
export class ViewInvocationNode extends QueryObjectNode<'view_invocation', ViewInvocationBody> {
  #parameters: Readonly<Record<string, string>> | undefined;

  constructor(parameterized: ParameterizedViewNode, values: ViewInvocationValues) {
    super('view_invocation', { parameterized, values });
  }

  /** Passes the parameterized view to `mark`. The values are data. */
  override markInterned(mark: InternedMark): void {
    mark.node(this.body.parameterized);
  }

  /** The parameterized view and the values. */
  protected override keyContent(): unknown {
    return this.body;
  }

  /** A view no route addresses, bound to no param value. */
  static unrouted(parameterized: ParameterizedViewNode): ViewInvocationNode {
    return new ViewInvocationNode(parameterized, NO_INVOCATION_VALUES);
  }

  /** The parameterized view of the route's pattern. */
  get parameterized(): ParameterizedViewNode {
    return this.body.parameterized;
  }

  get values(): ViewInvocationValues {
    return this.body.values;
  }

  /** This invocation with `parameterized` in place of its parameterized view. */
  withParameterized(parameterized: ParameterizedViewNode): ViewInvocationNode {
    return new ViewInvocationNode(parameterized, this.values);
  }

  /**
   * The values the route binds to SQL placeholders: each param value, and the
   * host frame id as `_host_frame_id`.
   *
   * This is a kept value of one entry without a key: the node builds the
   * record on the first read from {@link values} alone. The invocation owns
   * it.
   */
  get parameters(): Readonly<Record<string, string>> {
    return (this.#parameters ??= {
      ...this.values.params,
      [HOST_FRAME_ID]: this.values.hostFrameId,
    });
  }
}

const EMPTY_VIEW_INVOCATION = ViewInvocationNode.unrouted(emptyParameterizedView());

/**
 * The empty view bound to no value: what a caller with no frame plans
 * against, where authored SQL compiles as written.
 */
export function emptyViewInvocation(): ViewInvocationNode {
  return EMPTY_VIEW_INVOCATION;
}
