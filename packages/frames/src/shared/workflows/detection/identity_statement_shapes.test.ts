import { describe, expect, test } from 'vitest';
import type {
  ResolvedDetectionAppears,
  ResolvedDetectionDisappears,
  ResolvedDetectionValueChange,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { parameterizedViewOf } from '../../testing/view_fixtures.ts';
import type { SeenInstanceNode } from './detection_instance_node.ts';
import {
  INPUT,
  RUN,
  instanceOf,
  isInstanceStatement,
  keptShapes,
  stageInstanceStatements,
  stageStatements,
  stepQuery,
} from './testing/statement_shapes.ts';

const VIEW = parameterizedViewOf({});

/** The authored structure every identity detection of a test shares. */
const AUTHORED = {
  from: 'hostmetrics',
  where: "MetricName = 'system.cpu.time'",
  group_by: 'HostName',
} as const;

/** The statements of the seen detection `detection`: the sightings, the seed and the advance, then the stages. */
function seenStatements(
  detection: { appears: ResolvedDetectionAppears } | { disappears: ResolvedDetectionDisappears },
) {
  const instance = instanceOf(detection, VIEW) as SeenInstanceNode;
  return {
    sightings: stepQuery(instance.sightings),
    seed: stepQuery(instance.seed(RUN.occurrence.ms)),
    advance: stepQuery(instance.advance(RUN.occurrence.ms, INPUT)),
    ...stageStatements(instance.stages()),
    ...(instance.emits !== null && stageStatements({ emits: instance.emits }, 'settled ')),
  };
}

/** Appears configurations that differ in the horizon, the debounce and `no_data`. */
const APPEARS: ReadonlyArray<
  Pick<ResolvedDetectionAppears, 'remember' | 'alert' | 'initialization'>
> = [
  { alert: { levels: { info: 'true' } } },
  { remember: 5, alert: { levels: { info: 'true' }, for: 3 } },
  { remember: '2d', alert: { levels: { info: 'true' }, for: '10m', no_data: 'hold' } },
  {
    remember: '12h',
    alert: { levels: { info: 'true' }, for: { up: 2 }, no_data: 'hold' },
    initialization: { max_source_range: '1h' },
  },
];

/** Disappears configurations that differ in the horizon, the grace and `no_data`. */
const DISAPPEARS: ReadonlyArray<Pick<ResolvedDetectionDisappears, 'forget' | 'alert'>> = [
  { alert: { levels: { warning: 'misses >= 1' } } },
  { forget: 10, alert: { levels: { warning: 'misses >= 1' }, for: 3 } },
  { forget: '1d', alert: { levels: { warning: 'misses >= 1' }, for: '5m', no_data: 'hold' } },
];

/** Value change configurations that differ in the horizon and the initialization. */
const VALUE_CHANGES: ReadonlyArray<
  Pick<ResolvedDetectionValueChange, 'remember' | 'initialization'>
> = [{}, { remember: '1d' }, { remember: '30d', initialization: { batch: false } }];

describe('identity statement shapes', () => {
  test('appears detections that differ only in configuration share every kept statement', () => {
    const shapes = keptShapes(APPEARS, (configuration) =>
      seenStatements({ appears: { ...AUTHORED, ...configuration } }),
    );
    // The sightings, the seed, the advance, the output rows, the predicate
    // flags, the alert machine and the transition record.
    expect(shapes).toEqual({
      sightings: 1,
      seed: 1,
      advance: 1,
      'query 0': 1,
      'query 1': 1,
      'query 2': 1,
      'machine 0 held': 1,
      'machine 0 output': 1,
      'machine 0 state': 1,
      'machine 0 transition': 1,
      'emit 0.0': 1,
      'settled emit 0.0': 1,
    });
  });

  test('disappears detections that differ only in configuration share every kept statement', () => {
    const shapes = keptShapes(DISAPPEARS, (configuration) =>
      seenStatements({ disappears: { ...AUTHORED, ...configuration } }),
    );
    expect(shapes).toEqual({
      sightings: 1,
      seed: 1,
      advance: 1,
      'query 0': 1,
      'query 1': 1,
      'query 2': 1,
      'machine 0 held': 1,
      'machine 0 output': 1,
      'machine 0 state': 1,
      'machine 0 transition': 1,
      'emit 0.0': 1,
      'emit 1.0': 1,
    });
  });

  test('value change detections that differ only in configuration share every kept statement', () => {
    const shapes = keptShapes(VALUE_CHANGES, (configuration) => {
      const instance = instanceOf(
        {
          value_change: {
            ...AUTHORED,
            value: 'any(Version)',
            alert: { levels: { info: 'true' } },
            ...configuration,
          },
        },
        VIEW,
      );
      return {
        ...stageStatements(instance.stages(null)),
        ...(instance.emits !== null && stageStatements({ emits: instance.emits }, 'settled ')),
      };
    });
    // The observations, the changed rows, the predicate flags, the alert
    // machine and the transition record.
    expect(shapes).toEqual({
      'query 0': 1,
      'query 1': 1,
      'query 2': 1,
      'machine 0 held': 1,
      'machine 0 output': 1,
      'machine 0 state': 1,
      'machine 0 transition': 1,
      'emit 0.0': 1,
      'settled emit 0.0': 1,
    });
  });

  test('a kept seen node passes an instance statement in every steady-state run', () => {
    const statements = (kept: boolean) => {
      const instance = instanceOf(
        { disappears: { ...AUTHORED, ...DISAPPEARS[0]! } },
        VIEW,
        kept,
      ) as SeenInstanceNode;
      return {
        advance: isInstanceStatement(instance.advance(RUN.occurrence.ms, INPUT)),
        // The seed runs once, on the first occurrence, with the occurrence end as a literal.
        seed: isInstanceStatement(instance.seed(RUN.occurrence.ms)),
        // The sightings, the output rows and the predicate flags.
        ...stageInstanceStatements(instance.stages()),
      };
    };
    expect({ kept: statements(true), run: statements(false) }).toEqual({
      kept: { advance: true, seed: false, 'query 0': true, 'query 1': true, 'query 2': true },
      run: { advance: false, seed: false, 'query 0': false, 'query 1': false, 'query 2': false },
    });
  });

  test('a kept value change node passes an instance statement in every run', () => {
    const statements = (kept: boolean) =>
      stageInstanceStatements(
        instanceOf(
          {
            value_change: {
              ...AUTHORED,
              value: 'any(Version)',
              alert: { levels: { info: 'true' } },
            },
          },
          VIEW,
          kept,
        ).stages(null),
      );
    // The observations, the changed rows and the predicate flags.
    expect({ kept: statements(true), run: statements(false) }).toEqual({
      kept: { 'query 0': true, 'query 1': true, 'query 2': true },
      run: { 'query 0': false, 'query 1': false, 'query 2': false },
    });
  });
});
