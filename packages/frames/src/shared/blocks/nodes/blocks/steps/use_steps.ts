import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BlockStep } from '@noemata/frames-schema/blocks/nodes/blocks/steps/steps_schema.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useKeyedScopes } from '../../../runtime/hooks/use_keyed_scopes.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { extractWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { useRowLinkTarget } from '../link/use_link_target.ts';
import type { ElementStepProps } from './steps_element.ts';

/**
 * The element props of each step and the child blocks of the steps that have
 * one, keyed by step index.
 */
export function useSteps(steps: readonly BlockStep[]): {
  steps: ElementStepProps[];
  children: Record<string, Block>;
} {
  const keys = steps.map((_, index) => String(index));
  const scopes = useKeyedScopes(keys);
  const edits = useAsyncValue(
    steps.map((step, index) => scopes.run(keys[index]!, () => useRowLinkTarget(step.edit))),
  );
  const children = useMemo(
    () =>
      Object.fromEntries(
        steps.flatMap((step, index) => {
          const { title: _title, description: _description, edit: _edit, ...rest } = step;
          const child = extractWithBlock(rest);
          // Cast needed: TS can't correlate variant type+value through a computed key.
          return child === null ? [] : [[String(index), { [child.type]: child.value } as Block]];
        }),
      ),
    [steps],
  );
  return {
    steps: steps.map((step, index) => {
      const edit = edits[index];
      return {
        title: step.title,
        ...(step.description !== undefined && { description: step.description }),
        ...(edit && { edit }),
      };
    }),
    children,
  };
}
