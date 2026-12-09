import { describe, expect, it } from 'vitest';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { emptyViewInstance } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import { StatementRecording } from './statement_pages.ts';

describe('StatementRecording', () => {
  it('records each statement that the engine compiles, and returns its compile', () => {
    const base = createMockDBEngine();
    const recording = new StatementRecording();
    const engine = recording.engine(base);
    const query = q.uncached.syntax.statement('SELECT 1');
    const compiled = engine.compileStatement(emptyViewInstance(TEST_NODE_HOST), query);
    expect(
      recording.compiles.map((recorded) => ({
        query: recorded.query === query,
        compiled: recorded.compiled === compiled,
      })),
    ).toEqual([{ query: true, compiled: true }]);
  });
});
