import { otelOverview, otelServices } from './opentelemetry.ts';
import type { Scenario } from './scenario.ts';
import { UnknownScenarioError } from './scenario_errors.ts';

/** Scenarios available to Gantry runs. */
export const SCENARIOS: readonly Scenario[] = [otelOverview, otelServices];

/**
 * Resolves the requested scenario IDs, or returns every scenario when omitted.
 * @throws {UnknownScenarioError} when an ID is not registered.
 */
export function resolveScenarios(ids: readonly string[] | undefined): readonly Scenario[] {
  if (ids === undefined) {
    return SCENARIOS;
  }
  const byId = new Map(SCENARIOS.map((scenario) => [scenario.id, scenario]));
  const unknown = ids.filter((id) => !byId.has(id));
  if (unknown.length > 0) {
    throw new UnknownScenarioError({ unknown, known: [...byId.keys()] });
  }
  return ids.map((id) => byId.get(id) as Scenario);
}
