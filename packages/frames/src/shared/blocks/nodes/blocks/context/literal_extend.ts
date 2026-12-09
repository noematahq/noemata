import mapValues from 'lodash-es/mapValues.js';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';

/** A `@block/context` extend map binding each field as an `@expr/literal`. */
export function literalExtend(fields: Record<string, unknown>): ContextExtend {
  return mapValues(fields, (value) => ({ '@expr/literal': value }));
}
