import type { ElementArc } from '@noemata/frames/shared/blocks/nodes/blocks/arc/arc_element.ts';
import type { BlockArcInput } from '@noemata/frames-schema/blocks/nodes/blocks/arc/arc_schema.ts';
import { createVizPanelReducer, variantId, variantPanelProps } from '../panel/build_panel.ts';
import { reduceToArcElement } from './reduce_to_arc_element.ts';

/** Reducer for `@block/arc`. Panel props and `id` ride inside the variant tag, beside the channels. */
export default createVizPanelReducer<BlockArcInput, ElementArc>(reduceToArcElement, {
  getPanelProps: variantPanelProps,
  getId: variantId,
});
