import { describe, expect, it } from 'vitest';
import { printAST } from '@noemata/clickhouse-sql/print_ast.ts';
import { ASTStaleFragmentError } from '@noemata/sql/ast/ast_errors.ts';
import { ASTRegion } from '@noemata/sql/ast/ast_region.ts';
import type { ComposedStatement } from '@noemata/sql/composed_statement.ts';
import { entriesKeepingAST, releasedKeptAST } from '@noemata/sql/testing/kept_ast_entries.ts';
import { Table } from '@noemata/table/table.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import {
  COMPILE_AGAINST_VIEW,
  createMockDBEngine,
} from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import type { CompiledStatement } from '../db/compile_statement.ts';
import { statementQuery } from '../db/instance_statement.ts';
import { planSQL } from '../db/engine_plan.ts';
import type { DBEngine } from '../db/db_engine.ts';
import { frameRuntime } from '../db/frame_runtime.ts';
import { unavailableHTTPService } from '../effects/http_service.ts';
import { unavailableAgentSessionService } from '../effects/agent_session_service.ts';
import { runFrame } from '../runner/run_frame.ts';
import { createFrameFixture, type FrameFixture } from '../testing/frame_fixture.ts';
import { hostViewInstance, workflowInstanceOf } from '../testing/workflow_instance.ts';
import { workflowWorkspace } from '../testing/workflow_workspace.ts';
import { runWorkflowPipeline } from '../workflows/runtime/run_pipeline.ts';
import { createWorkflowRegistries } from '../workflows/runtime/workflow_registries.ts';
import { unavailableCommandRunner } from '../commands/unavailable_command_runner.ts';
import type { FrameStore } from './frame_store.ts';

const FRAME = '@frames/svc.frame.json';
const PAGE = '@frames/svc.page.json';
const WORKFLOWS = '@frames/svc/checks.workflows.json';

const FILES = {
  [FRAME]: JSON.stringify({
    view: { tables: { events: { table: { from: 'events', timestamp: 'Timestamp' } } } },
  }),
  [PAGE]: JSON.stringify({
    title: 'svc',
    page: {
      '@block/context': {
        extend: {
          rows: {
            '@expr/query': {
              from: 'events',
              select: ['ServiceName', { as: { errors: 'countIf(Severity >= 17)' } }],
              where: "ServiceName != '' AND Severity > 0",
              group_by: ['ServiceName'],
            },
          },
        },
        block: { '@block/stat': { title: 'errors', value: { '@expr/get': 'rows' } } },
      },
    },
  }),
  [WORKFLOWS]: JSON.stringify({
    workflows: {
      errors: {
        title: 'Errors',
        enabled: true,
        schedule: { every: '5m' },
        execute: {
          threshold: {
            from: 'events',
            value: 'countIf(Severity = 17)',
            group_by: 'ServiceName',
            alert: { levels: { warning: { above: 1 } } },
          },
        },
      },
    },
  }),
};

/** The evaluation that the mock engine returns for the statement of the detection. */
const EVALUATION = Table.fromDocuments([
  {
    ServiceName: 'checkout',
    value: 2,
    'noemata.internal.alert.key': 'checkout',
  },
]);

/** Lets the store apply a changed file and notify its subscribers. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/**
 * A mock engine that compiles each statement against its view instance, as
 * the engine of a database does, and records every statement it compiled.
 */
function recordingEngine(): { engine: DBEngine; compiled: RecordedCompile[] } {
  const inner = createMockDBEngine({
    compile: COMPILE_AGAINST_VIEW,
    query: async (_query, options) => (options?.format === 'arrow' ? EVALUATION : []),
  });
  const compiled: RecordedCompile[] = [];
  const engine: DBEngine = {
    ...inner,
    compileStatement: (instance, statement, context, options) => {
      const result = inner.compileStatement(instance, statement, context, options);
      compiled.push({ ...result, query: statementQuery(statement) });
      return result;
    },
  };
  return { engine, compiled };
}

/** Renders the page of the frame `svc`, which compiles its query. */
async function renderPage(store: FrameStore, engine: DBEngine): Promise<void> {
  await runFrame({
    frameStore: store,
    dbEngine: engine,
    routeId: 'svc',
    commands: null,
    triggers: false,
    roundTimerange: false,
  });
}

/** Runs one occurrence of the detection workflow, which compiles its statements. */
async function runDetection(store: FrameStore, engine: DBEngine): Promise<void> {
  const { entries } = await store.listWorkflows();
  const view = await hostViewInstance(store, WORKFLOWS);
  const instance = workflowInstanceOf(entries[0]!.resolved, view);
  const from = Date.UTC(2026, 0, 1);
  await runWorkflowPipeline({
    runtime: await frameRuntime(engine, instance),
    runId: `${instance.workflow.ref}/0`,
    workspace: workflowWorkspace({}),
    window: {
      from: new Date(from).toISOString(),
      to: new Date(from + 300_000).toISOString(),
      interval_ms: 300_000,
    },
    lookbackLimitMs: null,
    state: null,
    completed: [],
    progress: null,
    services: {
      log: () => {},
      emit: { send: () => {}, available: true },
      http: unavailableHTTPService,
      agentSessions: unavailableAgentSessionService,
      commands: unavailableCommandRunner,
    },
    signal: new AbortController().signal,
    onStepCompleted: async () => {},
    onProgress: async () => {},
    registries: createWorkflowRegistries(),
    timeoutMs: 5_000,
  });
}

/** The number of nodes of the table of `store` that keep an AST fragment. */
function keepingNodes(store: FrameStore): number {
  let keeping = 0;
  for (const node of store.interning.nodes()) {
    if (node.keptAST(store.dialect.query.name) !== undefined) {
      keeping++;
    }
  }
  return keeping;
}

/** The statement AST of the compiled tree of `statement`, composed into `region` as a render composes it. */
function compose(
  store: FrameStore,
  statement: CompiledStatement,
  region: ASTRegion,
): ComposedStatement {
  return store.dialect.query.ast(statement.node, {
    region,
    levels: false,
    parameters: undefined,
    interning: statement.interning,
  });
}

/** The name of the error that `read` throws. */
function thrownBy(read: () => unknown): string {
  try {
    read();
    return 'nothing';
  } catch (error) {
    return error instanceof Error ? error.name : String(error);
  }
}

/** The SQL text and the semantic SQL of the plan of `statement`, which are the two renders of a plan. */
function rendered(engine: DBEngine, statement: RecordedCompile): [string, string] {
  const plan = engine.plan(statement, { closed: true });
  return [planSQL(plan), plan.semantic(statement.query, {}).parameterized];
}

/** A compile that the recording engine recorded, with the query that compiled. */
interface RecordedCompile extends CompiledStatement {
  readonly query: QueryNode;
}

/**
 * Removes every file of the fixture, one store update each, and returns how
 * many entries that kept a fragment the releases dropped, and how many of
 * those still keep one.
 */
async function releasedByRemovingEveryFile(
  store: FrameStore,
  files: FrameFixture,
): Promise<{ released: number; stillKeeping: number }> {
  const dialect = store.dialect.query.name;
  const keeping = entriesKeepingAST(store.interning, dialect);
  for (const path of [WORKFLOWS, PAGE, FRAME]) {
    await files.remove(path);
    await flush();
  }
  return releasedKeptAST(store.interning, dialect, keeping);
}

describe('the kept AST fragments of a frame store', () => {
  it('are referenced by the statements of a page query and of a workflow, and written once', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store({ schemaValidation: false });
    const { engine, compiled } = recordingEngine();
    await renderPage(store, engine);
    const page = compiled.length;
    await runDetection(store, engine);
    const first = compiled.length;
    const dialect = store.dialect.query.name;
    const kept = store.interning.astRegion!;
    // The closed nodes of the store's table that the renders of the plans composed and kept.
    const keptNodes = keepingNodes(store);
    const written = [kept.writePoint, kept.indexCount, kept.bytes];
    const keeping = entriesKeepingAST(store.interning, dialect).length;

    using region = ASTRegion.create(false);
    const references = compiled.map((statement) => {
      using composed = compose(store, statement, region);
      return composed.statement.regions.includes(kept);
    });
    const keys = compiled.map((statement) => planSQL(engine.plan(statement, { closed: true })));
    // The next render of the page and the next occurrence compile and plan the same statements.
    await renderPage(store, engine);
    await runDetection(store, engine);
    const again = compiled
      .slice(first)
      .map((statement) => planSQL(engine.plan(statement, { closed: true })));

    expect({
      statements: [page > 0, first > page, compiled.length === first * 2],
      interning: compiled.every((statement) => statement.interning === store.interning),
      // The page's query and the detection's evaluation, which read the view's table.
      references: [references[0], references[page]],
      keptNodes: keptNodes > 0,
      keeping: keeping >= keptNodes,
      again,
      written: [kept.writePoint, kept.indexCount, kept.bytes],
      keepingAfter: entriesKeepingAST(store.interning, dialect).length,
    }).toEqual({
      statements: [true, true, true],
      interning: true,
      references: [true, true],
      keptNodes: true,
      keeping: true,
      again: keys,
      written,
      keepingAfter: keeping,
    });
    store.dispose();
  });

  it('are dropped by the release of a store update, and their chunks are freed when the open statements have closed', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store({ schemaValidation: false });
    const { engine, compiled } = recordingEngine();
    await renderPage(store, engine);
    await runDetection(store, engine);
    const kept = store.interning.astRegion!;
    const before = compiled.map((statement) => rendered(engine, statement));

    using region = ASTRegion.create(false);
    // A statement AST that an execution holds open over the update.
    const open = compose(store, compiled[0]!, region);
    const text = printAST(open.statement, { pretty: false }).sql;
    const frees = kept.freePoint;
    const fragments = await releasedByRemovingEveryFile(store, files);
    const whileOpen = {
      frees: kept.freePoint - frees,
      // The open statement still reads the kept fragments that the release dropped.
      reads: printAST(open.statement, { pretty: false }).sql === text,
      // The plans of a mounted page and of a running occurrence render after the release.
      sameText: compiled.every(
        (statement, index) => rendered(engine, statement).join() === before[index]!.join(),
      ),
    };
    open[Symbol.dispose]();
    const closed = {
      freed: kept.freePoint > frees,
      // A read of the closed statement meets a freed chunk and is refused.
      read: thrownBy(() => printAST(open.statement, { pretty: false })),
      sameText: compiled.every(
        (statement, index) => rendered(engine, statement).join() === before[index]!.join(),
      ),
    };
    store.dispose();

    expect({
      released: fragments.released > 0,
      stillKeeping: fragments.stillKeeping,
      whileOpen,
      closed,
      // The table of a disposed store keeps no fragment, and the statement composes without it.
      disposed: compiled.every(
        (statement, index) => rendered(engine, statement).join() === before[index]!.join(),
      ),
    }).toEqual({
      released: true,
      stillKeeping: 0,
      whileOpen: { frees: 0, reads: true, sameText: true },
      closed: { freed: true, read: ASTStaleFragmentError.name, sameText: true },
      disposed: true,
    });
  });
});
