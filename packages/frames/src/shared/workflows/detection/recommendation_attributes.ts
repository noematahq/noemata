import type { ComposedEmitValue } from '@noemata/frames-schema/effects/composed_emit.ts';
import type { RecommendationDefinition } from '@noemata/frames-schema/workflows/detection/recommendation_schema.ts';
import { RECOMMENDATION_ATTRIBUTES } from '../records/detection_attributes.ts';
import { workflowRefValue } from './detection_record.ts';

/**
 * Add advice without changing row selection; preserve prior attributes on
 * unmatched rows. The advice is named `recommendation.name`, or the run's
 * workflow ref without one.
 */
export function recommendationAttributes(
  recommendation: RecommendationDefinition | undefined,
  attributes: Record<string, ComposedEmitValue>,
): Record<string, ComposedEmitValue> {
  if (recommendation === undefined) {
    return attributes;
  }
  const advice: Record<string, ComposedEmitValue> = {
    ...recommendation.attributes,
    [RECOMMENDATION_ATTRIBUTES.name]:
      recommendation.name === undefined ? workflowRefValue() : { literal: recommendation.name },
    [RECOMMENDATION_ATTRIBUTES.title]: recommendation.title,
    [RECOMMENDATION_ATTRIBUTES.body]: recommendation.body,
  };
  return {
    ...attributes,
    ...Object.fromEntries(
      Object.entries(advice).map(([name, value]) => [
        name,
        recommendation.where === undefined
          ? value
          : {
              conditional: {
                where: recommendation.where,
                value,
                otherwise: attributes[name] ?? null,
              },
            },
      ]),
    ),
  };
}
