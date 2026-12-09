import { describe, expect, test } from 'vitest';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import type { DetectionDefinition } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import {
  applyDetectionRuntimeSettings,
  detectionRuntimeSettings,
} from './detection_runtime_settings.ts';

test.each(['appears', 'disappears'] as const)('resolves %s initialization bounds', (kind) => {
  const settings = { max_source_range: { '@expr/get_context': 'seed_range' } } as const;
  const definition = { from: 'traces', group_by: 'ServiceName', initialization: settings };
  const input: DetectionDefinition =
    kind === 'appears' ? { appears: definition } : { disappears: definition };
  expect(detectionRuntimeSettings(input)).toEqual({ [kind]: { initialization: settings } });
  expect(
    applyDetectionRuntimeSettings(input, {
      [kind]: { initialization: { max_source_range: '1h' } },
    }),
  ).toEqual({ [kind]: { ...definition, initialization: { max_source_range: '1h' } } });
  expect(() => applyDetectionRuntimeSettings(input, { [kind]: { initialization: {} } })).toThrow(
    DetectionConfigError,
  );
});

const burnRate: DetectionDefinition = {
  burn_rate: {
    from: 'spans',
    sli: 'Availability',
    objective: { '@expr/get_context': 'objective' },
    window: { '@expr/get_context': 'window' },
  },
};

describe('detection runtime settings', () => {
  test.each([
    { source_retention: '7d' },
    { component_store: { catch_up: { max_source_range: '1h' } } },
  ])('rejects resolved changes storage settings: %j', (removed) => {
    const input: DetectionDefinition = {
      changes: { from: 'traces', value: 'count()', window: '1h' },
    };
    expect(() =>
      applyDetectionRuntimeSettings(input, { changes: { window: '1h', ...removed } }),
    ).toThrow(DetectionConfigError);
  });

  test('projects and reconstructs settings without touching staged SQL', () => {
    expect(detectionRuntimeSettings(burnRate)).toEqual({
      burn_rate: {
        objective: { '@expr/get_context': 'objective' },
        window: { '@expr/get_context': 'window' },
      },
    });
    expect(
      applyDetectionRuntimeSettings(burnRate, { burn_rate: { objective: 99.9, window: '30d' } }),
    ).toEqual({
      burn_rate: {
        from: 'spans',
        sli: 'Availability',
        objective: 99.9,
        window: '30d',
      },
    });
  });

  test.each([
    { burn_rate: { objective: 100, window: '30d' } },
    { burn_rate: { objective: 99.9, window: 'soon' } },
    { burn_rate: { objective: { '@expr/get_context': 'again' }, window: '30d' } },
  ])('rejects invalid resolved settings before planning', (settings) => {
    expect(() => applyDetectionRuntimeSettings(burnRate, settings)).toThrow(DetectionConfigError);
  });

  test('reconstructs directional alert persistence and comparator operands', () => {
    const threshold: DetectionDefinition = {
      threshold: {
        from: 'spans',
        value: 'count()',
        alert: {
          for: { up: { '@expr/get_context': 'up' }, down: { '@expr/get_context': 'down' } },
          levels: { warning: { above: { '@expr/get_context': 'threshold' } } },
          emit: { log: {} },
        },
      },
    };
    expect(
      applyDetectionRuntimeSettings(threshold, {
        threshold: { alert: { for: { up: 2, down: '5m' }, levels: { warning: { above: 10 } } } },
      }),
    ).toMatchObject({
      threshold: {
        alert: {
          for: { up: 2, down: '5m' },
          levels: { warning: { above: 10 } },
          emit: { log: {} },
        },
      },
    });
  });

  test('rejects a resolved threshold alert without levels', () => {
    const threshold: DetectionDefinition = {
      threshold: {
        from: 'spans',
        value: 'count()',
        alert: { levels: { warning: { above: 10 } }, emit: { log: {} } },
      },
    };
    expect(() => applyDetectionRuntimeSettings(threshold, { threshold: { alert: {} } })).toThrow(
      DetectionConfigError,
    );
  });

  test('a top-level emit alongside an alert block passes through both fields', () => {
    const threshold: DetectionDefinition = {
      threshold: {
        from: 'spans',
        value: 'count()',
        alert: { levels: { warning: { above: 10 } } },
        emit: { log: { event_name: 'top' } },
      },
    };
    const resolved = applyDetectionRuntimeSettings(threshold, {
      threshold: { alert: { levels: { warning: { above: 10 } } } },
    });
    expect(resolved).toEqual({
      threshold: {
        from: 'spans',
        value: 'count()',
        emit: { log: { event_name: 'top' } },
        alert: { levels: { warning: { above: 10 } } },
      },
    });
  });

  test('reconstructs a recommendation while preserving its authored action', () => {
    const threshold: DetectionDefinition = {
      threshold: {
        from: 'spans',
        value: 'count()',
        alert: {
          levels: { info: { below: { '@expr/get_context': 'target' } } },
          for: { '@expr/get_context': 'for' },
          emit: { log: {} },
        },
        recommend: { title: { literal: 'Review' }, body: { literal: 'Consolidate this service.' } },
      },
    };
    expect(
      applyDetectionRuntimeSettings(threshold, {
        threshold: { alert: { levels: { info: { below: 3 } }, for: 2 } },
      }),
    ).toMatchObject({
      threshold: {
        alert: {
          levels: { info: { below: 3 } },
          for: 2,
          emit: { log: {} },
        },
        recommend: { body: { literal: 'Consolidate this service.' } },
      },
    });
  });

  test('keeps the authored alert emit, which planning resolves', () => {
    const threshold: DetectionDefinition = {
      threshold: {
        from: 'spans',
        value: 'count()',
        alert: { levels: { warning: { above: 10 } }, emit: false },
      },
    };
    const resolved = applyDetectionRuntimeSettings(threshold, {
      threshold: { alert: { levels: { warning: { above: 10 } } } },
    });
    expect(resolved).toEqual({
      threshold: {
        from: 'spans',
        value: 'count()',
        alert: { levels: { warning: { above: 10 } }, emit: false },
      },
    });
  });

  test('burn_rate `alert: true` expands to the workbook lattice without an authored emit', () => {
    const burnRate: DetectionDefinition = {
      burn_rate: {
        from: 'spans',
        sli: 'Availability',
        objective: 99.9,
        window: '30d',
        alert: true,
      },
    };
    const resolved = applyDetectionRuntimeSettings(burnRate, {
      burn_rate: { objective: 99.9, window: '30d' },
    });
    expect(resolved).toMatchObject({
      burn_rate: {
        alert: {
          levels: {
            critical: expect.stringContaining('>= 14.4'),
            warning: expect.stringContaining('>= 3'),
          },
        },
      },
    });
    expect('emit' in (resolved as { burn_rate: { alert: object } }).burn_rate.alert).toBe(false);
  });

  test('burn_rate `alert: false` runs recording-only — no alert field on the resolved detection', () => {
    const burnRate: DetectionDefinition = {
      burn_rate: {
        from: 'spans',
        sli: 'Availability',
        objective: 99.9,
        window: '30d',
        alert: false,
      },
    };
    const resolved = applyDetectionRuntimeSettings(burnRate, {
      burn_rate: { objective: 99.9, window: '30d' },
    });
    expect('alert' in (resolved as { burn_rate: Record<string, unknown> }).burn_rate).toBe(false);
  });

  test('burn_rate `alert: true` with `alert.emit` authored expands lattice but keeps the authored emit — via true then object override is not supported; this is documented', () => {
    // Only `alert: true` and `alert: <object>` are meaningful; there is no
    // spelling for "workbook lattice + custom emit". Authors who want that
    // spell the lattice as an authored object and set `emit` on it.
    const burnRate: DetectionDefinition = {
      burn_rate: {
        from: 'spans',
        sli: 'Availability',
        objective: 99.9,
        window: '30d',
        alert: { levels: { critical: 'burn_long_1 >= 14.4' }, emit: { log: {} } },
      },
    };
    const resolved = applyDetectionRuntimeSettings(burnRate, {
      burn_rate: { objective: 99.9, window: '30d' },
    });
    expect(resolved).toMatchObject({
      burn_rate: {
        alert: {
          levels: { critical: 'burn_long_1 >= 14.4' },
          emit: { log: {} },
        },
      },
    });
  });
});
