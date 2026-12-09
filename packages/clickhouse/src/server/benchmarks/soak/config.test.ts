import { expect, test } from 'vitest';
import { packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import {
  scenarioFiles,
  DEFAULT_CONFIG,
  WORKFLOW_PATH,
  DETECTORS,
  scenarioOwners,
  startTime,
  windowCount,
} from './config.ts';

test('soak preserves shipped detectors and gives each offset a disjoint service cohort', () => {
  const files = packFiles();
  const original = JSON.parse(
    files['@frames/@opentelemetry/detectors.workflows.json']!,
  ) as WorkflowsFileDefinition;
  const wrapped = scenarioFiles(files, { ...DEFAULT_CONFIG, services: 4 });
  const result = JSON.parse(wrapped[WORKFLOW_PATH]!) as WorkflowsFileDefinition;
  expect(Object.keys(result.workflows!)).toHaveLength(10);
  for (const name of DETECTORS.filter((name) => name !== 'burn')) {
    for (const offset of [0, 17037]) {
      const source = original.workflows![name]!;
      const actual = result.workflows![`${name}-${offset}`]!;
      if (!('execute' in source) || !('execute' in actual)) {
        throw new Error('Expected detector workflow');
      }
      const [kind, body] = Object.entries(source.execute)[0]!;
      const expectedWhere = [
        body.where,
        offset === 0
          ? "ServiceName IN ('service-0', 'service-2')"
          : "ServiceName IN ('service-1', 'service-3')",
      ]
        .filter(Boolean)
        .join(' AND ');
      expect(actual).toEqual({ ...source, execute: { [kind]: { ...body, where: expectedWhere } } });
    }
  }
  expect(wrapped['@frames/@opentelemetry/detectors.workflows.json']).toBe(
    files['@frames/@opentelemetry/detectors.workflows.json'],
  );
});

test('matrix owners have equal detector inputs and separate frame roots share the view imports', () => {
  const files = packFiles();
  const matrix = {
    detectors: ['service_error_rate'] as const,
    owners: 3,
    views: 'separate' as const,
  };
  const result = scenarioFiles(files, { ...DEFAULT_CONFIG, concurrency: 1, matrix });
  const original = JSON.parse(
    files['@frames/@opentelemetry/detectors.workflows.json']!,
  ) as WorkflowsFileDefinition;
  const definitions = Array.from({ length: 3 }, (_, index) => {
    const directory = `@frames/@soak/service_error_rate-${index}`;
    const workflow = JSON.parse(
      result[`${directory}/soak.workflows.json`]!,
    ) as WorkflowsFileDefinition;
    expect(result[`${directory}/index.frame.json`]).toBe(
      files['@frames/@opentelemetry/index.frame.json'],
    );
    return Object.values(workflow.workflows);
  });
  expect(definitions).toEqual(
    Array.from({ length: 3 }, () => [original.workflows.service_error_rate]),
  );
});

test('global owner counts preserve the same ordered query windows', () => {
  const windows = [1, 10, 100].map((owners) => {
    const config = {
      ...DEFAULT_CONFIG,
      ticks: 6000 / owners,
      concurrency: 1,
      matrix: {
        detectors: ['service_error_rate'] as const,
        owners,
        views: 'shared' as const,
        timeline: 'global' as const,
      },
    };
    return {
      start: startTime(config),
      count: windowCount(config),
      owners: scenarioOwners(config).length,
    };
  });
  expect(windows.map(({ start, count }) => ({ start, count }))).toEqual(
    Array.from({ length: 3 }, () => ({ start: windows[0]!.start, count: 6000 })),
  );
  expect(windows.map(({ owners }) => owners)).toEqual([1, 10, 100]);
});

test('the mixed workload preserves the frame store order used by existing recordings', () => {
  expect(scenarioOwners(DEFAULT_CONFIG).map(({ id }) => id)).toEqual([
    'burn-0',
    'burn-17037',
    'operation_error_rate-0',
    'operation_error_rate-17037',
    'service_error_rate_change-0',
    'service_error_rate_change-17037',
    'service_error_rate-0',
    'service_error_rate-17037',
    'service_throughput_spike-0',
    'service_throughput_spike-17037',
  ]);
});
