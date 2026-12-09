import { expect, it, vi } from 'vitest';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import {
  schedulerTestContext,
  TEST_DEFINITION,
  TEST_OCCURRENCE,
} from '@noemata/workflows/server/scheduler/scheduler_test_context.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { createRequestLimiter } from '../../shared/db/request_limiter.ts';

it.each([4, 32])(
  'drains 128 runs at capacity %i through an eight-request database budget',
  async (capacity) => {
    const context = await schedulerTestContext();
    const limiter = createRequestLimiter(8);
    const release = Promise.withResolvers<void>();
    let activeRuns = 0;
    let activeRequests = 0;
    let peakRuns = 0;
    let peakRequests = 0;
    let completed = 0;
    context.workflows.splice(
      0,
      1,
      ...Array.from({ length: 128 }, (_, i) => ({
        ref: `@frames/test.workflows.json#budget-${i}`,
        path: '@frames/test.workflows.json',
        resolved: WorkflowNode.of(
          {
            ...TEST_DEFINITION,
            schedule: { every: '5m', phase: { fixed: '0s' } },
          },
          { ref: '@frames/test.workflows.json#test', contextDocuments: [] },
          TEST_NODE_HOST,
        ),
        contextDocuments: [],
      })),
    );
    vi.spyOn(context.pool, 'execute').mockImplementation(async (request) => {
      activeRuns += 1;
      peakRuns = Math.max(peakRuns, activeRuns);
      try {
        await limiter.run(
          async () => {
            activeRequests += 1;
            peakRequests = Math.max(peakRequests, activeRequests);
            try {
              await release.promise;
            } finally {
              activeRequests -= 1;
            }
          },
          { signal: request.signal, work: { kind: 'workflow' } },
        );
        completed += 1;
        return { workflowHash: 'test', completed: { outputs: [] } };
      } finally {
        activeRuns -= 1;
      }
    });
    const scheduler = context.create(capacity === 32 ? {} : { capacity });
    try {
      await scheduler.tick(new Date(TEST_OCCURRENCE.getTime() + 1000));
      await vi.waitFor(() =>
        expect({ activeRuns, activeRequests }).toEqual({
          activeRuns: capacity,
          activeRequests: Math.min(capacity, 8),
        }),
      );
      release.resolve();
      await scheduler.idle();
      expect({ completed, peakRuns, peakRequests, activeRuns, activeRequests }).toEqual({
        completed: 128,
        peakRuns: capacity,
        peakRequests: Math.min(capacity, 8),
        activeRuns: 0,
        activeRequests: 0,
      });
    } finally {
      release.resolve();
      await context.dispose();
    }
  },
);
