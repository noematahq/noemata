import type { InMemoryPlannerDecision } from '@noemata/frames/shared/db/in_memory_planner_observer.ts';

/** Refusals for queries whose inputs are all available in memory. */
export type PlannerCoverage = Map<string, { count: number; example: string }>;

/** A fresh accumulator for one isolated integration test file. */
export function createPlannerCoverage(): PlannerCoverage {
  return new Map();
}

/** Records local refusals and keeps the first SQL example for each reason. */
export function recordPlannerDecision(
  coverage: PlannerCoverage,
  decision: InMemoryPlannerDecision,
): void {
  if (decision.in_memory === 'accepted' || decision.database_tables.length > 0) {
    return;
  }
  const entry = coverage.get(decision.reason) ?? { count: 0, example: decision.sql };
  entry.count += 1;
  coverage.set(decision.reason, entry);
}

/** Returns local refusal counts keyed by reason. */
export function plannerRefusalCounts(coverage: PlannerCoverage): Record<string, number> {
  return Object.fromEntries([...coverage].sort().map(([reason, { count }]) => [reason, count]));
}

/** Refusal reasons and SQL examples for assertion failures. */
export function formatPlannerCoverage(coverage: PlannerCoverage): string {
  const lines = ['| Refusal | Statements | Example |', '| ------- | ---------- | ------- |'];
  for (const [reason, { count, example }] of [...coverage].sort()) {
    lines.push(`| \`${reason}\` | ${count} | \`${example.replace(/\s+/g, ' ').slice(0, 100)}\` |`);
  }
  return lines.join('\n');
}
