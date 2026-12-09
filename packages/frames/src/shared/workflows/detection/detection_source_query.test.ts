import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { thresholdDetectionNode } from './detection_node.ts';
import { detectionSourceStatementRun } from './detection_source_query.ts';

/** The statement run of the threshold `value` over the table `from`. */
function statementRun(from: string, value: string, kept: boolean) {
  const node = thresholdDetectionNode(testInterning.cached, { from, value });
  return detectionSourceStatementRun(
    testInterning.cached,
    { relation: node.source.relation(testDialect, testInterning.cached), items: node.items },
    'query',
    kept,
  );
}

describe('detectionSourceStatementRun', () => {
  test('runs the module-level node query of its tag with the bound statement as the argument', () => {
    const first = statementRun('traces', 'avg(Duration)', true);
    const second = statementRun('logs', 'count()', false);
    expect({
      sharedQuery: first.run.query === second.run.query,
      firstArgument: first.run.arguments === first.statement,
      secondArgument: second.run.arguments === second.statement,
      distinctStatements: first.statement !== second.statement,
    }).toEqual({
      sharedQuery: true,
      firstArgument: true,
      secondArgument: true,
      distinctStatements: true,
    });
  });
});
