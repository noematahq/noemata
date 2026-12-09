import { describe, expect, test } from 'vitest';
import type {
  ResolvedDetectionExtract,
  ResolvedDetectionThreshold,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { RecommendationDefinition } from '@noemata/frames-schema/workflows/detection/recommendation_schema.ts';
import { parameterizedViewOf } from '../../testing/view_fixtures.ts';
import { instanceOf, keptShapes, stageStatements } from './testing/statement_shapes.ts';

const VIEW = parameterizedViewOf({});

/**
 * The authored structure every extract of a test shares. Every item names
 * its column, `_ts` included, so the emit source is bound; an extract whose
 * columns come from data builds its emit statement in each run.
 */
const EXTRACT = {
  from: 'logs',
  where: 'SeverityNumber >= 17',
  select: [
    { as: { ServiceName: 'ServiceName' } },
    { as: { Body: 'Body' } },
    { as: { SeverityNumber: 'SeverityNumber' } },
    { as: { _ts: '_ts' } },
  ],
  alert: { levels: { critical: 'SeverityNumber >= 21', warning: 'SeverityNumber >= 17' } },
} as const satisfies Partial<ResolvedDetectionExtract>;

/** Extract emits that differ in the names of their attributes and in literal values. */
const EXTRACT_EMITS: ReadonlyArray<ResolvedDetectionExtract['emit']> = [
  { log: { attributes: { service: { sql: 'ServiceName' }, team: { literal: 'web' } } } },
  {
    log: { attributes: { 'service.name': { sql: 'ServiceName' }, owner: { literal: 'a' } } },
  },
  {
    log: {
      attributes: { svc: { sql: 'ServiceName' }, tier: { literal: 'gold' } },
      event_name: 'error.burst',
    },
  },
];

/** The authored structure every recommending threshold of a test shares. */
const THRESHOLD = {
  from: 'traces',
  group_by: 'ServiceName',
  value: 'count()',
  alert: { levels: { info: { below: 3 } } },
} as const satisfies Partial<ResolvedDetectionThreshold>;

/** Recommendations that differ in their name, their literal title and body, and the names of their literal attributes. */
const RECOMMENDATIONS: readonly RecommendationDefinition[] = [
  {
    name: 'Service consolidation',
    title: { literal: 'Consolidate the service' },
    body: { literal: 'Merge it.' },
    attributes: { savings_unit: { literal: 'cores' } },
  },
  {
    name: 'Rightsizing',
    title: { literal: 'Rightsize' },
    body: { literal: 'Shrink it.' },
    attributes: { unit: { literal: 'bytes' } },
  },
  { title: { literal: 'Review' }, body: { literal: 'Review the service.' } },
];

/** The statements of the stages and the settled emits of `detection`. */
function statements(
  detection: { extract: ResolvedDetectionExtract } | { threshold: ResolvedDetectionThreshold },
) {
  const instance = instanceOf(detection, VIEW);
  return {
    ...stageStatements(instance.stages(null)),
    ...(instance.emits !== null && stageStatements({ emits: instance.emits }, 'settled ')),
  };
}

describe('extract and recommendation statement shapes', () => {
  test('extracts whose emits differ in attribute names and literals share every kept statement', () => {
    const shapes = keptShapes(EXTRACT_EMITS, (emit) =>
      statements({ extract: { ...EXTRACT, emit } }),
    );
    // The selected rows and the emit.
    expect(shapes).toEqual({ 'query 0': 1, 'settled emit 0.0': 1 });
  });

  test('thresholds whose recommendations differ in names and literals share every kept statement', () => {
    const shapes = keptShapes(RECOMMENDATIONS, (recommend) =>
      statements({ threshold: { ...THRESHOLD, recommend } }),
    );
    // The evaluation, the alert machine, the transition record with the
    // advice, and the settled gauge and alert metrics.
    expect(shapes).toEqual({
      'query 0': 1,
      'machine 0 held': 1,
      'machine 0 output': 1,
      'machine 0 state': 1,
      'machine 0 transition': 1,
      'emit 0.0': 1,
      'settled emit 0.0': 1,
      'settled emit 0.1': 1,
    });
  });
});
