import type { Element } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { inspectable, type InspectableOptions } from '../nodes/blocks/inspectable/inspectable.ts';
import {
  type Reducer,
  type ReducerResult,
  delegateResult,
  elementResult,
  nullResult,
} from '../runtime/reducer.ts';

/**
 * Create a reducer that maps block props to an element.
 * Returns `nullResult()` when the reduce function returns null.
 */
export function createBlockToElementReducer<P = unknown, U extends Element | null = Element | null>(
  reduce: (props: P) => U,
): Reducer<P> {
  return {
    reduce(props: P): ReducerResult {
      const element = reduce(props);
      if (element === null) {
        return nullResult();
      }
      return elementResult(element);
    },
  };
}

/**
 * Creates a reducer that wraps its element in an `@element/inspectable`
 * boundary. `boundary` derives sizing options from authored props before the
 * element resolves. Without it, the boundary shrink-wraps the element.
 */
export function createInspectableElementReducer<P, U extends Element>(
  reduce: (props: P) => U,
  boundary?: (props: P) => InspectableOptions,
): Reducer<P> {
  return {
    reduce(props: P): ReducerResult {
      return elementResult(inspectable(() => elementResult(reduce(props)), boundary?.(props)));
    },
  };
}

/**
 * Create a reducer that delegates to another block (transparent).
 */
export function createBlockToBlockReducer<P = unknown, U extends Block | null = Block | null>(
  reduce: (props: P) => U,
): Reducer<P> {
  return {
    reduce(props: P): ReducerResult {
      const block = reduce(props);
      if (block === null) {
        return nullResult();
      }
      return delegateResult(block);
    },
  };
}
