import { afterAll, expect } from 'vitest';
import { inMemoryPlannerObserver } from '@noemata/frames/shared/db/in_memory_planner_observer.ts';
import {
  createPlannerCoverage,
  formatPlannerCoverage,
  plannerRefusalCounts,
  recordPlannerDecision,
} from './planner_coverage.ts';

const coverage = createPlannerCoverage();
let expectedRefusals: Readonly<Record<string, number>> = {};

/** Sets this file's expected local refusal counts. An empty record expects no refusals. */
export function expectPlannerRefusals(expected: Readonly<Record<string, number>>): void {
  expectedRefusals = expected;
}

const record: typeof inMemoryPlannerObserver.current = (decision) =>
  recordPlannerDecision(coverage, decision);
inMemoryPlannerObserver.current = record;

// Register this hook before file-local hooks. Vitest runs those hooks first.
// This check then includes decisions recorded during file teardown.
afterAll(() => {
  inMemoryPlannerObserver.current = null;
  expect(
    plannerRefusalCounts(coverage),
    `Unexpected in-memory planner refusals.\n${formatPlannerCoverage(coverage)}`,
  ).toEqual(expectedRefusals);
});
