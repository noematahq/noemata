import { describe, expect, it } from 'vitest';
import {
  createPlannerCoverage,
  formatPlannerCoverage,
  plannerRefusalCounts,
  recordPlannerDecision,
} from './planner_coverage.ts';

describe('planner refusal expectations', () => {
  it('counts local refusals by reason and retains a diagnostic SQL example', () => {
    const coverage = createPlannerCoverage();
    recordPlannerDecision(coverage, { in_memory: 'accepted', sql: 'SELECT 1' });
    for (const sql of ['SELECT unsupported(1)', 'SELECT unsupported(2)']) {
      recordPlannerDecision(coverage, {
        in_memory: 'refused',
        reason: 'unsupported function',
        sql,
        database_tables: [],
      });
    }
    recordPlannerDecision(coverage, {
      in_memory: 'refused',
      reason: 'unsupported join',
      sql: 'SELECT * FROM ext JOIN ext2 USING id',
      database_tables: [],
    });
    expect(plannerRefusalCounts(coverage)).toEqual({
      'unsupported function': 2,
      'unsupported join': 1,
    });
    expect(coverage.get('unsupported function')).toEqual({
      count: 2,
      example: 'SELECT unsupported(1)',
    });
    expect(formatPlannerCoverage(coverage)).toContain('SELECT unsupported(1)');
  });

  it.each(['logs', 'logs_view', 'system.columns'])(
    'does not report database reads of %s',
    (table) => {
      const coverage = createPlannerCoverage();
      recordPlannerDecision(coverage, {
        in_memory: 'refused',
        reason: 'unsupported function',
        sql: `SELECT unsupported(id) FROM ext JOIN ${table} USING id`,
        database_tables: [table],
      });
      expect(plannerRefusalCounts(coverage)).toEqual({});
      expect(formatPlannerCoverage(coverage)).not.toContain(table);
      expect(formatPlannerCoverage(coverage)).not.toContain('unsupported function');
    },
  );

  it('keeps refusal counts separate by file and reason', () => {
    const first = createPlannerCoverage();
    const second = createPlannerCoverage();
    recordPlannerDecision(second, {
      in_memory: 'refused',
      reason: 'unsupported function',
      sql: 'SELECT unsupported(1)',
      database_tables: [],
    });
    expect(plannerRefusalCounts(first)).toEqual({});
    expect(plannerRefusalCounts(second)).toEqual({ 'unsupported function': 1 });
    expect(plannerRefusalCounts(second)).not.toEqual({ 'unsupported join': 1 });
  });
});
