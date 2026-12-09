import type { ViewMeasure } from '@noemata/frames-schema/view/measure/measure.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import {
  measureNode,
  type ViewMeasureNode,
} from '@noemata/frames-schema/view/measure/measure_node.ts';

/** The measure node of `measure`, for a test's measure scalar. */
export function testMeasure(measure: ViewMeasure): ViewMeasureNode {
  return measureNode(testInterning.cached, measure, '');
}
