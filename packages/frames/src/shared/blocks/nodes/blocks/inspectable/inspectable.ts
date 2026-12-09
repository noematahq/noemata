import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type {
  ExpressibleHeight,
  ExpressibleWidth,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { BoxSizeProps } from '@noemata/frames-schema/blocks/nodes/blocks/layout_options.ts';
import type { Element } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { DeferredNode } from '../../../runtime/reducer.ts';

/**
 * Element output for `@element/inspectable` as reducers produce it. The host
 * renderer injects the engine `nodeId` before the component renders — see
 * {@link InspectableComponentProps}.
 */
interface ElementInspectableInput {
  /**
   * Whether the wrapped element fills its parent's flex slot. The producer
   * declares this because the boundary is emitted before the child resolves
   * and cannot infer the child's sizing. When omitted, the boundary
   * shrink-wraps the child.
   */
  fill?: boolean;
  /**
   * Declared height of the wrapped element in pixels. Panels derive this value
   * from an authored row count. The renderer uses it for the direct child's
   * first-load skeleton when no previous measurement exists.
   */
  height?: number;
  /**
   * Deferred child work, resolved inside the boundary. Deferral keeps the
   * boundary rendered while the child suspends or fails. A resolved element
   * cannot be used here because the child must resolve inside the boundary.
   */
  children: DeferredNode;
}

export type ElementInspectable = {
  '@element/inspectable': ElementInspectableInput;
};

/** Props received by the inspectable component, including its engine node ID. */
export interface InspectableComponentProps extends Omit<ElementInspectableInput, 'children'> {
  /** Engine node ID injected by the renderer for click-time actions. */
  nodeId: string;
  /**
   * Child element resolved by the renderer. The component never receives a
   * `DeferredNode`.
   */
  children: Element;
}

/** What a producer declares about the element an inspect boundary wraps. */
export type InspectableOptions = Pick<ElementInspectableInput, 'fill' | 'height'>;

/**
 * Wrap an element so it becomes an inspect boundary — a reducer emits this
 * around its own output to register for the inspect overlay. `InspectableComponent`
 * renders the child transparently until inspect mode is on, then makes it
 * hover-highlightable and clickable.
 *
 * The `nodeId` is not passed here — the host renderer injects it from the
 * snapshot node's own id (see {@link InspectableComponentProps}).
 *
 * @example
 * ```ts
 * return inspectable(() => elementResult(panel), panelBoundary(props));
 * ```
 */
export function inspectable(
  children: DeferredNode,
  options?: InspectableOptions,
): ElementInspectable {
  return {
    '@element/inspectable': {
      ...(options?.fill && { fill: true }),
      ...(options?.height !== undefined && { height: options.height }),
      children,
    },
  };
}

/**
 * Returns boundary options for a block whose component always renders at 100%
 * width (`@block/search`, `@block/filter_bar`). Inside a row, a boundary that
 * doesn't fill shrinks to its content and the block with it.
 */
export function fullWidthBoundary(): InspectableOptions {
  return { fill: true };
}

/**
 * Whether an authored dimension fills. Expressions count as filling because
 * the boundary is emitted before their values resolve; otherwise a filling
 * child could collapse inside a shrink-wrapping boundary.
 */
function fillsAxis(dimension: ExpressibleWidth | ExpressibleHeight | undefined): boolean {
  return dimension === 'fill' || isExpression(dimension);
}

/**
 * Returns boundary options for a block sized by authored `width` and `height`.
 * The boundary fills when either dimension is `fill` or an expression.
 */
export function sizedBoundary({ width, height }: BoxSizeProps): InspectableOptions {
  return { fill: fillsAxis(width) || fillsAxis(height) };
}
