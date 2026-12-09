import type { BlockStepsProps } from '@noemata/frames-schema/blocks/nodes/blocks/steps/steps_schema.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import type { ElementStepState, ElementSteps } from './steps_element.ts';
import { useSteps } from './use_steps.ts';

function stateOf(index: number, current: number): ElementStepState {
  return index === current ? 'current' : index < current ? 'done' : 'upcoming';
}

/** Reducer for `@block/steps`. */
export default createBlockToElementReducer<BlockStepsProps, ElementSteps>((props) => {
  const { steps, children } = useSteps(props.steps);
  const [current] = useAsyncValue([useExpressionValue<number>(props.current)]);
  const shown = useMemo(
    () =>
      Object.fromEntries(Object.entries(children).filter(([index]) => Number(index) <= current)),
    [children, current],
  );
  return {
    '@element/steps': {
      steps: steps.map((step, index) => ({ ...step, state: stateOf(index, current) })),
      children: shown,
    },
  };
});
