import type React from 'react';
import type { AbstractNode } from '@noemata/frames/shared/blocks/runtime/node.ts';

/**
 * Recursively replace `AbstractNode` occurrences with `React.ReactNode`.
 *
 * Preserves the structural shape of the input type — arrays map to arrays,
 * records map to records, null maps to null, primitives pass through.
 *
 * Used by {@link ComponentProps} to transform element input children into
 * their rendered equivalents.
 *
 * The `AbstractNode` check uses a secondary `keyof` guard to avoid a
 * structural-typing pitfall: `Record<\`@block/${string}\`, unknown>` is
 * vacuously satisfied by any object that has no `@block/...` keys (e.g.
 * `{ title: Block; body: Block }`). The `keyof` guard ensures only types
 * whose keys are all `@block/...` or `@element/...` prefixed are mapped
 * to `ReactNode`; other records recurse into their values.
 */
type MapToReactNode<T> = [T] extends [null]
  ? null
  : T extends AbstractNode
    ? keyof T & string extends `@block/${string}` | `@element/${string}`
      ? React.ReactNode
      : { [K in keyof T]: MapToReactNode<T[K]> }
    : T extends readonly (infer U)[]
      ? MapToReactNode<U>[]
      : T extends Record<string, unknown>
        ? { [K in keyof T]: MapToReactNode<T[K]> }
        : T;

/**
 * Transform an element input type into component props.
 *
 * Replaces the `children` key (if present) with the rendered equivalent
 * via {@link MapToReactNode}, leaving all other keys untouched.
 */
export type ComponentProps<TInput> = {
  [K in keyof TInput]: K extends 'children' ? MapToReactNode<TInput[K]> : TInput[K];
};

/**
 * A React function component that renders a specific element type's props.
 *
 * The `TInput` parameter is the element's input type (e.g. `ElementTextInput`).
 * `children` in the input is automatically mapped to pre-rendered React elements
 * via {@link ComponentProps}.
 */
export type Component<TInput = Record<string, unknown>> = (
  props: ComponentProps<TInput>,
) => React.ReactElement | null;

/**
 * Extract the `Component` type from an `Element` type.
 *
 * Given `{ '@element/text': ElementTextInput }`, produces `Component<ElementTextInput>`.
 *
 * @example
 * ```ts
 * const TextComponent: ComponentElement<ElementText> = ({ text, size, color }) => { ... };
 * ```
 */
export type ComponentElement<TElement extends Record<string, unknown>> = Component<
  TElement[keyof TElement]
>;

/**
 * Type-erased `Component` for heterogeneous registries.
 *
 * `Component<SpecificProps>` is not assignable to `Component<Record<string, unknown>>`
 * due to function parameter contravariance. `AnyComponent` uses `any` to allow
 * registries to store components with different prop types.
 */

export type AnyComponent = Component<any>;
