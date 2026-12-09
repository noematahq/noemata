import {
  dataContext,
  declarationContext,
  operatorContext,
  registerFragmentInputContext,
  stepsContext,
  valueContext,
  type AuthoredContext,
} from './authored_context.ts';

const pipelineOperators: AuthoredContext = {
  child() {
    return operatorContext;
  },
};

const pipelineProps = declarationContext({ steps: pipelineOperators }, { fallback: valueContext });

/** `[from, item]`, whose second item is the props of the standalone form if it has `steps`. */
const pipelinePair: AuthoredContext = {
  child(key, item) {
    return key === 1 && item.keys.includes('steps') ? pipelineProps : stepsContext.child(key, item);
  },
};

/** The input contexts of the fragment types whose input is not a generic value. */
registerFragmentInputContext('@expr/literal', () => dataContext);
/**
 * The input of `@expr/pipeline` is `[head, ...operators]`, or the object forms
 * `{ steps }` and `{ from, steps }`, where `steps` holds operators.
 */
registerFragmentInputContext('@expr/pipeline', (node) =>
  node.type !== 'array' ? pipelineProps : node.length === 2 ? pipelinePair : stepsContext,
);
