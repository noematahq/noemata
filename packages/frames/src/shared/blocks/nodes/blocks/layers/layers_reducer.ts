import type { ElementLayers } from '@noemata/frames/shared/blocks/nodes/blocks/layers/layers_element.ts';
import type { BlockLayersInput } from '@noemata/frames-schema/blocks/nodes/blocks/layers/layers_schema.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';

/** Reducer for `@block/layers`. Normalizes shorthand and produces `@element/layers`. */
export default createBlockToElementReducer<BlockLayersInput, ElementLayers>((input) => {
  const layers = Array.isArray(input) ? input : input.layers;

  return {
    '@element/layers': {
      children: layers,
    },
  };
});
