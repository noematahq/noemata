import {
  type AbstractElement,
  ELEMENT_FRAGMENT,
  isBlock,
  isElement,
} from '@noemata/frames/shared/blocks/runtime/node.ts';
import type { Engine } from '../../runtime/engine.ts';
import type { RuntimeError } from '../../runtime/engine_errors.ts';
import { delegateResult, elementResult, nullResult } from '../../runtime/reducer.ts';
import type { NodeResolution, Reducer } from '../../runtime/reducer.ts';
import { createTestEngine } from './create_test_engine.ts';

type RawReducerReturn = Record<string, unknown> | null;

/**
 * Create a test Engine where each provided reducer is preloaded
 * (synchronous on `registry.get`). Reducers can return raw blocks,
 * elements, or null — the helper wraps them into `NodeResolution`.
 */
export async function createPreloadedEngine(
  reducers: Record<string, (props: Record<string, unknown>) => RawReducerReturn>,
  onError?: (error: RuntimeError) => void,
): Promise<Engine> {
  const extraBlocks: Record<string, Reducer> = {};
  for (const [type, reduceFn] of Object.entries(reducers)) {
    extraBlocks[type] = {
      reduce(props: Record<string, unknown>): NodeResolution {
        const raw = reduceFn(props);
        if (raw === null) return nullResult();
        if (isBlock(raw)) return delegateResult(raw);
        if (isElement(raw)) return elementResult(raw);
        return nullResult();
      },
    };
  }
  if (!extraBlocks['@block/fragment']) {
    extraBlocks['@block/fragment'] = {
      reduce(props: Record<string, unknown>): NodeResolution {
        return elementResult({
          [ELEMENT_FRAGMENT]: { children: props['children'] },
        } as AbstractElement);
      },
    };
  }
  return createTestEngine(extraBlocks, undefined, onError);
}
