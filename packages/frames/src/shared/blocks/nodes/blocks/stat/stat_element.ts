import type { ScalarValue } from '@noemata/table/scalar.ts';
import type { ElementEmpty } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty_element.ts';
import {
  type BlockStatPolarity,
  type BlockStatDelta,
} from '@noemata/frames-schema/blocks/nodes/blocks/stat/stat_schema.ts';
import type { TextColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { Format } from '@noemata/format/format.ts';

export interface ElementStatInput {
  /**
   * Omitted entirely when there is nothing to slot (an all-absent children
   * record reduces to `null`).
   */
  children?: {
    /**
     * The block's empty state, present exactly when its result is empty — see
     * {@link ElementEmptyInput}, whose presence is the verdict. Render it in the
     * box the chart would have filled.
     */
    empty?: ElementEmpty;
  };
  format?: Format;
  value: ScalarValue;
  /** Set for a compact stat, which packs the value and the delta line closer. */
  compact?: boolean;
  /** Resolved semantic tone for the value text. */
  color?: TextColor;
  /** Caption on the line under the value, after the delta when there is one. */
  label?: string;
  /**
   * What the value is read against. Present only when the source carried a
   * background; it renders as the delta.
   */
  background?: {
    value: ScalarValue;
    delta?: BlockStatDelta;
    /**
     * Which direction is good: `positive` (up, the default), `negative`
     * (down — error rates, latencies), or `neutral` (no judgement).
     */
    polarity?: BlockStatPolarity;
  };
}

export type ElementStat = {
  '@element/stat': ElementStatInput;
};
