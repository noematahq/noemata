import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { BlockCaseInput } from '@noemata/frames-schema/blocks/nodes/blocks/case/case_schema.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { ELEMENT_FRAGMENT } from '../../../runtime/node.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import type { NodeResolution } from '../../../runtime/reducer.ts';
import { elementResult } from '../../../runtime/reducer.ts';
import { blockCaseSelector } from './block_case_selector.ts';

/**
 * Selects the matching `@block/case` block and renders it without a wrapper.
 */
export default {
  reduce(props: BlockCaseInput): NodeResolution {
    const selector = useMemo(() => expr('@expr/case', blockCaseSelector(props)), [props]);
    const compile = useCompiler();
    const selected = useAsyncValue(
      useObservable(compile<Block | undefined>(selector, useReadableContext())),
    );
    return elementResult({ [ELEMENT_FRAGMENT]: { children: selected ?? null } });
  },
};
