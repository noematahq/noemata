import mapValues from 'lodash-es/mapValues.js';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';

/**
 * Build the `@block/context` `extend` map that seeds a frame's resolved
 * params into the page scope, one `@expr/literal` per param. The values
 * are non-writable (a plain literal, not settable state), so `{Name:Type}`
 * query placeholders and `@expr/handlebars` reads resolve them as read-only
 * route state — identical to query-string params.
 *
 * Shared by the render host (the frame detail page) and the integration
 * test harness so both seed params the same way.
 */
export function frameParamsContextExtend(
  params: Record<string, string>,
): Record<string, Expression> {
  return mapValues(params, (value) => expr('@expr/literal', value));
}
