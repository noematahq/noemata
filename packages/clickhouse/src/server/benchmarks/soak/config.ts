import assert from 'node:assert/strict';
import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import { EPOCH } from '../cases.ts';
import type { ControlConfig } from './control_config.ts';

export const WORKFLOW_PATH = '@frames/@opentelemetry/soak.workflows.json';
export const INTERVAL_MS = 300_000;
export const DETECTORS = [
  'service_error_rate',
  'operation_error_rate',
  'service_error_rate_change',
  'service_throughput_spike',
  'burn',
] as const;
export interface SoakConfig {
  control?: ControlConfig;
  ticks: number;
  services: number;
  concurrency: number;
  matrix?: {
    detectors: readonly (typeof DETECTORS)[number][];
    owners: number;
    views: 'shared' | 'separate';
    timeline?: 'global';
  };
}
export const DEFAULT_CONFIG: SoakConfig = { ticks: 600, services: 16, concurrency: 4 };
export function startTime(config: SoakConfig): number {
  return EPOCH - Math.floor(windowCount(config) * 0.75) * INTERVAL_MS;
}
export function scenarioFiles(
  files: Record<string, string>,
  config: SoakConfig,
): Record<string, string> {
  const source = JSON.parse(
    files['@frames/@opentelemetry/detectors.workflows.json']!,
  ) as WorkflowsFileDefinition;
  const workflows: WorkflowsFileDefinition['workflows'] = {};
  for (const name of DETECTORS) {
    if (name === 'burn') {
      workflows[name] = {
        enabled: true,
        title: 'Service availability burn',
        schedule: { every: '5m' },
        execute: {
          burn_rate: {
            from: 'traces',
            where: "ServiceName != ''",
            group_by: 'ServiceName',
            sli: 'EntryAvailability',
            objective: 99.9,
            window: '1d',
            alert: true,
          },
        },
      };
    } else {
      const definition = source.workflows?.[name];
      assert(definition);
      workflows[name] = definition;
    }
  }
  if (config.matrix) {
    const result = { ...files };
    const shared: WorkflowsFileDefinition['workflows'] = {};
    for (const owner of scenarioOwners(config)) {
      const definition = workflows[owner.detector]!;
      if (config.matrix.views === 'shared') {
        shared[owner.id] = definition;
      } else {
        const directory = owner.path.slice(0, owner.path.lastIndexOf('/'));
        result[`${directory}/index.frame.json`] = files['@frames/@opentelemetry/index.frame.json']!;
        result[owner.path] = JSON.stringify({ workflows: { [owner.id]: definition } });
      }
    }
    if (config.matrix.views === 'shared') {
      result[WORKFLOW_PATH] = JSON.stringify({ workflows: shared });
    }
    return result;
  }
  const partitioned: WorkflowsFileDefinition['workflows'] = {};
  for (const [name, definition] of Object.entries(workflows)) {
    assert('execute' in definition);
    for (const offset of [0, 17037]) {
      const selected = Array.from({ length: config.services }, (_, i) => i)
        .filter((i) => i % 2 === (offset === 0 ? 0 : 1))
        .map((i) => `'service-${i}'`)
        .join(', ');
      const execute = definition.execute;
      assert('threshold' in execute || 'changes' in execute || 'burn_rate' in execute);
      const kind =
        'threshold' in execute ? 'threshold' : 'changes' in execute ? 'changes' : 'burn_rate';
      const body =
        'threshold' in execute
          ? execute.threshold
          : 'changes' in execute
            ? execute.changes
            : execute.burn_rate;
      assert(body.where === undefined || typeof body.where === 'string');
      const filtered = {
        ...body,
        where: [body.where, `ServiceName IN (${selected})`].filter(Boolean).join(' AND '),
      };
      partitioned[`${name}-${offset}`] = {
        ...definition,
        execute: { [kind]: filtered } as typeof execute,
      };
    }
  }
  return { ...files, [WORKFLOW_PATH]: JSON.stringify({ workflows: partitioned }) };
}

/** Independent state owners; separate roots still share the shipped view import graph. */
export function scenarioOwners(config: SoakConfig) {
  const matrix = config.matrix;
  const owners = (matrix?.detectors ?? DETECTORS).flatMap((detector) =>
    Array.from({ length: matrix?.owners ?? 2 }, (_, index) => {
      const offset = matrix === undefined && index === 1 ? 17037 : 0;
      const id = `${detector}-${matrix === undefined ? offset : index}`;
      return {
        id,
        detector,
        offset,
        path:
          matrix?.views === 'separate' ? `@frames/@soak/${id}/soak.workflows.json` : WORKFLOW_PATH,
      };
    }),
  );
  return matrix === undefined ? owners.sort((a, b) => a.id.localeCompare(b.id)) : owners;
}

/** Global timelines distribute a fixed sequence across independent state owners. */
export function windowCount(config: SoakConfig): number {
  return (
    config.ticks *
    (config.matrix?.timeline === 'global'
      ? config.matrix.detectors.length * config.matrix.owners
      : 1)
  );
}
