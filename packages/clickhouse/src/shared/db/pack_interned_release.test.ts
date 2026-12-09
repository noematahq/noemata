import { expect, it } from 'vitest';
import { collectGarbage } from '@noemata/dev-config/testing/collect_garbage.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { ALL_CATALOG_FILES } from '@noemata/frames/shared/catalog/catalog_filter.ts';
import { createMockCommandRunner } from '@noemata/frames/shared/commands/testing/mock_command_runner.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import { PageRenderHost } from '@noemata/frames/shared/store/page_render_host.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import { detectStepOf } from '@noemata/frames/shared/workflows/detection/workflow_detection_steps.ts';
import { WorkflowRuntimeHost } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import { QuerySelectNode } from '@noemata/sql/query_node.ts';
import { QuerySyntax } from '@noemata/sql/query_syntax.ts';
import { entriesKeepingAST, releasedKeptAST } from '@noemata/sql/testing/kept_ast_entries.ts';
import { RecordingInternedMark } from '@noemata/sql/testing/recording_interned_mark.ts';
import { releasedEntriesHeld } from '@noemata/sql/testing/released_entries.ts';
import { unmarkedBodyNodes } from '@noemata/sql/testing/unmarked_body_nodes.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../testing/clickhouse_test_view_dialect.ts';

/** A frame document that no pack workflow and none of {@link PAGES} reads. */
const DROPPED = '@frames/@vitest/index.frame.json';
const PAGES = ['@opentelemetry', '@clickhouse', '@noemata', '@claude_code', '@codex'];

/**
 * Leases every workflow of the packs on `host` and builds the detect step of
 * each. A function, so that only the returned leases keep a workflow.
 */
async function leaseWorkflows(store: FrameStore, host: WorkflowRuntimeHost): Promise<Disposable[]> {
  const { entries, errors } = await store.listWorkflows(ALL_CATALOG_FILES);
  expect([...errors.values()].flat()).toEqual([]);
  const leases = await Promise.all(entries.map((entry) => host.lease(entry.resolved, entry.path)));
  for (const lease of leases) {
    detectStepOf(lease.instance, store.dialect.query);
  }
  return leases;
}

/**
 * Renders every select that the table of `store` holds, so that each closed
 * select keeps an AST fragment in the region of the table. A function, so
 * that no frame keeps a select after it returned.
 */
function renderSelects(store: FrameStore): void {
  for (const node of store.interning.nodes()) {
    if (node instanceof QuerySelectNode) {
      store.dialect.query.render(node, { interning: store.interning });
    }
  }
}

// Parses every pack and builds the detect step of every pack workflow, which takes about 2 s.
it('releases no entry that a live owner holds, over every pack workflow and five pack pages', async () => {
  const fixture = await createFrameFixture(packFiles());
  const store = fixture.store({ dialect: CLICKHOUSE_TEST_VIEW_DIALECT });
  const engine = createMockDBEngine();
  using workflowHost = new WorkflowRuntimeHost(engine, store);
  using pageHost = new PageRenderHost(store, engine, createMockCommandRunner());
  // The leases stay open over the update, as those of running occurrences do.
  const running = await leaseWorkflows(store, workflowHost);
  for (const route of PAGES) {
    (await pageHost.resolve(route))[Symbol.dispose]();
  }
  renderSelects(store);

  const recording = new RecordingInternedMark(store.interning);
  store.markLiveOwners(recording);
  const unmarked = unmarkedBodyNodes(store.interning, recording);
  const entries = store.interning.size;
  let fragments = { released: 0, stillKeeping: 0 };
  const held = await releasedEntriesHeld(
    store.interning,
    async () => {
      // The list lives in this call only, so that it holds no released entry at the collection.
      const keeping = entriesKeepingAST(store.interning, store.dialect.query.name);
      await fixture.remove(DROPPED);
      for (let turn = 0; turn < 5; turn++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      fragments = releasedKeptAST(store.interning, store.dialect.query.name, keeping);
    },
    collectGarbage,
  );

  expect({
    workflows: running.length > 100,
    unentered: recording.unenteredCounts,
    unmarked,
    released: entries > store.interning.size,
    releasedFragments: fragments.released > 0,
    stillKeeping: fragments.stillKeeping,
    held: held.map((entry) => (entry instanceof QuerySyntax ? entry.position : entry.kind)),
  }).toEqual({
    workflows: true,
    unentered: {},
    unmarked: [],
    released: true,
    releasedFragments: true,
    stillKeeping: 0,
    held: [],
  });
  for (const lease of running) {
    lease[Symbol.dispose]();
  }
  store.dispose();
});
