import { mixedSignals } from './mixed_signals.ts';
import { noisyNeighbor } from './noisy_neighbor.ts';
import { serviceTopology } from './service_topology.ts';
import { simpleTrace } from './simple_trace.ts';
import type { ScenarioDefinition } from './types.ts';

/** Built-in scenario registry. Keys are stable identifiers. */
export const SCENARIOS: Readonly<Record<string, ScenarioDefinition>> = {
  simple_trace: simpleTrace,
  service_topology: serviceTopology,
  mixed_signals: mixedSignals,
  noisy_neighbor: noisyNeighbor,
};
