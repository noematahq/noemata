import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type {
  QueryFragment,
  QueryFragmentObject,
  QueryObject,
  RenderedFragment,
} from '@noemata/sql/query_fragment.ts';
import { compileQuery } from '@noemata/sql/compile/compile_query.ts';
import type { ViewSpec } from '@noemata/sql/compile/view_spec.ts';
import {
  q,
  type QueryNode,
  type QueryRenderOptions,
  type QueryTableNode,
  type RenderedQuery,
} from '@noemata/sql/query_node.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { Table } from '@noemata/table/table.ts';
import { scanSQL, substituteParameters } from '@noemata/sql/placeholders.ts';
import { isNumberText } from '@noemata/sql/compile/literal_slots.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { documentIdOrPath } from '@noemata/frames-store/get_frame_paths.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { encodeFrameIdSegments } from '../../../store/frame_id.ts';
import { resolveFrameLinkTarget } from '../../../store/link_target.ts';
import type { DBEngine } from '../../../db/db_engine.ts';
import type { DBQueryContext, FrameRuntime } from '../../../db/frame_runtime.ts';
import type { DBViewMetadata } from '../../../db/db_view_metadata.ts';
import type { QueryOptions } from '../../../db/query_options.ts';
import { frameRuntimeRoute } from '../../../db/frame_runtime_route.ts';
import { ViewCompiler } from '../../../db/view_compiler.ts';
import { NO_FILTERS, type ViewCompileOptions } from '../../../db/view_compile_options.ts';
import { filteredLevelContext } from '../../../db/filtered_level_context.ts';
import { compiledPlan } from '../../../db/compiled_plan.ts';
import type { PlanDriver } from '../../../db/engine_plan.ts';
import { PreparedStatement } from '../../../db/prepared_statement.ts';
import { NO_COMPILE_RESOURCES } from '../../../db/compile_resources.ts';
import { NO_REPORT_TIME } from '../../../db/plan_demand_reporter.ts';
import { compiledStatement } from '../../../db/compile_statement.ts';
import { InstanceStatement, statementQuery } from '../../../db/instance_statement.ts';
import { executeInMemoryOnly, executePlan } from '../../../db/execute_plan.ts';
import type { ContextDocument } from '../../../templates/template_registry.ts';
import { frameDocumentKind } from '../../../document/frame_document_kind.ts';
import type { PageInstanceNode } from '../../../document/page_instance_node.ts';
import { documentPageInstance } from '../../../testing/document_page_instance.ts';
import type { RouteDocument } from '../../../document/route_document.ts';
import { ExecutionRegions } from '../../../db/execution_regions.ts';
import { CallingThreadInMemoryEngine, type InMemoryEngine } from '../../../db/in_memory_engine.ts';
import { createInlineExecutor, type InMemoryExecutor } from '../../../db/in_memory_executor.ts';
import {
  emptyParameterizedView,
  type ParameterizedViewNode,
} from '../../../view/model/parameterized_view_node.ts';
import { ViewInstanceNode } from '../../../view/model/view_instance_node.ts';
import { ViewInvocationNode } from '../../../view/model/view_invocation_node.ts';
import { bindingParameters } from '../../../db/build_view_spec.ts';
import {
  NARROWS_EVERY_COLUMN,
  TEST_COMPILER_DRIVER,
  unroutedInstance,
} from '../../../testing/compile_view.ts';
import { TEST_VIEW_DIALECT } from '../../../testing/test_view_dialect.ts';
import { TEST_NODE_HOST } from '../../../testing/test_node_host.ts';
import { MergedDocument } from '../../../document/merged_document.ts';

/**
 * A test's compile of a statement's query against the view instance
 * `instance`. `context` is the root level's context, with the filters of
 * `options` when the level is filtered.
 */
export type MockCompile = (
  instance: ViewInstanceNode,
  query: QueryNode,
  context?: DBQueryContext,
  options?: ViewCompileOptions,
) => CompiledQuery;

/**
 * Overrides for a mock `DBEngine`. `render` and `query` replace the engine's
 * own; `compile` is what every statement the engine compiles goes through,
 * and `metadata` what every view's lookups answer.
 */
export interface MockDBEngineOverrides {
  render?: (node: QueryNode, options?: QueryRenderOptions) => RenderedQuery;
  query?: (query: QueryFragment, options?: QueryOptions) => Promise<any>;
  /** The compile of the statements the engine compiles; {@link compileMockNode} otherwise. */
  compile?: MockCompile;
  /** The lookups of a view instance; empty lookups otherwise. */
  metadata?: (instance: ViewInstanceNode) => DBViewMetadata;
  /** Runs the bound plans; the calling thread otherwise. */
  inMemoryExecutor?: InMemoryExecutor;
  /** Plans and runs the statements; the engine on the calling thread otherwise. */
  inMemoryEngine?: InMemoryEngine<unknown>;
  /** Reads the resources of the tables of a view instance; resolves at once otherwise. */
  discover?: (instance: ViewInstanceNode) => Promise<ViewInstanceNode>;
  /** The compiler of the engine, which also prepares its statements; {@link MOCK_COMPILER} otherwise. */
  compiler?: ViewCompiler;
}

/**
 * Overrides for individual `FrameRuntime` methods. Each key corresponds
 * to a method or sub-object; when provided, it replaces the default
 * no-op implementation.
 */
export interface MockFrameRuntimeOverrides {
  view?: ParameterizedViewNode;
  /** The values of the route the runtime serves, which its plans bind; none otherwise. */
  routeParams?: Readonly<Record<string, string>>;
  document?: RouteDocument;
  /** Template files (`@block/use` targets) the document pulls in. */
  contextDocuments?: readonly ContextDocument[];
  engine?: MockDBEngineOverrides;
  /** The compile of the runtime's statements; the identity compile of `compileMockNode` otherwise. */
  compileViewQuery?: (
    query: QueryNode,
    context?: DBQueryContext,
    relations?: ViewCompileOptions['relations'],
  ) => CompiledQuery;
  metadata?: Partial<DBViewMetadata>;
  /** Runs the plans the in-memory planner accepts; `executeInMemoryPlan` otherwise. */
  inMemoryExecutor?: InMemoryExecutor;
  /**
   * The host frame id that catalog `owner` filters compare against;
   * the document's route otherwise. `null` builds a runtime without a route.
   */
  hostFrameId?: string | null;
}

const EMPTY_FRAME_DEFINITION: FrameDefinition = {
  view: { tables: {} },
};

const EMPTY_DOCUMENT = MergedDocument.fromText(
  frameDocumentKind,
  JSON.stringify(EMPTY_FRAME_DEFINITION),
  {
    path: '@frames/__empty__.frame.json',
    cached: testInterning.cached,
  },
);

/** Render a `QueryNode` to a `QueryObject` through the test dialect, for a test that asserts on rendered SQL. */
export function renderMockNode(node: QueryNode): QueryObject {
  return testDialect.render(node);
}

/** A view with nothing to inject: the compile then reduces to parsing the text. */
const EMPTY_VIEW_SPEC: ViewSpec = {
  tables: { size: 0, keys: () => [], get: () => undefined, declaring: () => [] },
  scalars: new Map(),
  aggregating: new Set(),
  hidden: new Set(),
  parameters: {},
  build: testInterning.cached,
};

/**
 * A node compiled against a view with nothing to inject: the stand-in for
 * `compileViewQuery` / `ViewCompiler.compile` in test doubles. The real
 * compile parses authored text and the glue a structured query carries into
 * the tree before anything reads it, and the in-memory planner reads the
 * tree, so the mock runs the same parse rather than handing text on.
 *
 * The compiled statement names the process table. The mock compiles nodes of
 * any table, a store's among them, with the builders of `testInterning`, and
 * a render that named `testInterning` would keep fragments there that
 * reference the kept region of that store.
 */
export function compileMockNode(node: QueryNode): CompiledQuery {
  return {
    node: compileQuery(node, EMPTY_VIEW_SPEC, testDialect, { levels: () => EMPTY_VIEW_SPEC }),
    parameters: {},
    interning: q.process,
  };
}

/**
 * The compile of a mock engine's statements whose test gives none, which
 * binds the values of the statement's own parameters.
 */
const MOCK_COMPILE: MockCompile = (instance, query, context) => {
  const compiled = compileMockNode(query);
  // A compile against the view binds the values of its `{ param }` bindings.
  const bound = bindingParameters(instance.invocation.parameterized.bindings);
  return context?.values === undefined && Object.keys(bound).length === 0
    ? compiled
    : { ...compiled, parameters: { ...bound, ...context?.values } };
};

/**
 * The compiler of the test compiler driver, with every column narrowing the
 * scan: the compiler of a mock engine.
 */
export const MOCK_COMPILER = new ViewCompiler(TEST_COMPILER_DRIVER, NARROWS_EVERY_COLUMN);

/**
 * A mock compile that compiles a statement's query against its view instance
 * with {@link MOCK_COMPILER}, which applies the filters of the compile to its
 * filtered levels.
 */
export const COMPILE_AGAINST_VIEW: MockCompile = (instance, query, context, options) =>
  MOCK_COMPILER.compile(instance, query, context, options);

/** Compiles test queries against `view` with {@link MOCK_COMPILER}. */
export function compileOverView(
  view: ParameterizedViewNode,
): (query: QueryNode, context?: DBQueryContext) => CompiledQuery {
  const instance = unroutedInstance(view);
  return (query, context) => MOCK_COMPILER.compile(instance, query, context);
}

/** Wrap a query in an unsupported test function so engine-upload tests always execute remotely. */
export function compileMockNodeForDatabase(node: QueryNode): CompiledQuery {
  return compileMockNode(
    q.uncached.select({
      items: [q.uncached.selectStar()],
      from: derivedTable(node),
      where: q.uncached.syntax.expression('__test_remote_only()'),
    }),
  );
}

/** The node as a derived table; every node the tests compile is a query. */
function derivedTable(node: QueryNode): QueryTableNode {
  if (
    node.kind === 'param' ||
    node.kind === 'macro' ||
    node.kind === 'cte' ||
    node.kind === 'cse'
  ) {
    throw new Error(`a ${node.kind} node is not a query`);
  }
  return node as QueryTableNode;
}

/** The names of number types, which bind number text as written. */
const NUMBER_TYPE = /^(?:u?int|float|decimal)/i;

/**
 * Scalar literal syntax for the mock engine's statement inlining. Covers the
 * shapes a test binds (string / number / boolean, and the number text of a
 * literal slot value at a placeholder of a number type) and refuses the rest, so a
 * test asserting on inlined SQL exercises the real substitution path. The
 * dialect-complete version lives in the ClickHouse package, which `frames`
 * cannot depend on.
 */
function formatMockLiteral(value: unknown, type: string): string | null {
  if (type.toLowerCase() === 'identifier') {
    return typeof value === 'string' ? value : null;
  }
  if (typeof value === 'string' && NUMBER_TYPE.test(type) && isNumberText(value)) {
    return value;
  }
  if (typeof value === 'string') {
    return `'${value.replace(/'/g, "''")}'`;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return null;
}

/** Metadata over no database: every lookup answers nothing and every check passes. */
export function emptyMetadata(): DBViewMetadata {
  return {
    complete: async (request) => ({
      suggestions: [],
      range: { start: request.cursor, end: request.cursor },
    }),
    columns: async () => [],
    values: async () => [],
    // No database to introspect: a view table has no columns here, so consumers
    // degrade to the view's declared scalars.
    columnNames: async () => new Set(),
    check: async () => {},
    checkSeries: async () => [],
  };
}

/**
 * The mock's statement inlining: a literal substitution of the values the
 * test dialect can spell.
 */
export function bindMockStatement(query: QueryFragment | RenderedFragment): {
  executable: QueryFragmentObject;
  readable: string;
} {
  const executable = toFragmentObject(query);
  const scanned = scanSQL(testDialect, executable.sql);
  return {
    executable,
    readable: substituteParameters(scanned, executable.parameters, formatMockLiteral).sql,
  };
}

/**
 * Create a `DBEngine` with all methods stubbed out. Every statement compiles
 * through `overrides.compile` and every view's lookups are
 * `overrides.metadata`, so a test that swaps either sees its double behind
 * every view, the empty one included. The engine's compiler is
 * {@link MOCK_COMPILER}.
 */
export function createMockDBEngine(overrides?: MockDBEngineOverrides): DBEngine {
  const compile = overrides?.compile ?? MOCK_COMPILE;
  const compiler = overrides?.compiler ?? MOCK_COMPILER;
  const metadata = overrides?.metadata ?? emptyMetadata;
  const render = overrides?.render ?? ((node, options) => testDialect.render(node, options));
  const driver: PlanDriver = { queryDialect: testDialect, render, bind: bindMockStatement };
  const inMemoryExecutor = overrides?.inMemoryExecutor ?? createInlineExecutor();
  const statements = {
    engine:
      overrides?.inMemoryEngine ??
      new CallingThreadInMemoryEngine({
        dialect: testDialect.inMemoryStatements.dialect,
        rules: { [testDialect.name]: testDialect.inMemoryTypeRules },
      }),
    regions: new ExecutionRegions(),
  };
  const engine: DBEngine = {
    dialect: testDialect.name,
    queryDialect: testDialect,
    resolveQueryOptions(options) {
      const settings = options.settings?.[testDialect.name] ?? {};
      return {
        settings,
        inMemoryDialect:
          options.timeout !== undefined || options.allColumns
            ? undefined
            : testDialect.withQuerySettings(settings),
      };
    },
    // The mock has no caches to disable.
    measurementSettings: {},
    render,
    // An explicit `query` override fully replaces the default (so tests can
    // spy on / stub `engine.query`). The in-memory fast path runs before the
    // engine (`tryInMemoryQuery` in frames), so what reaches this default is
    // a query the planner refused; Arrow requests receive an empty `Table`.
    query:
      overrides?.query ??
      (async (_query: QueryFragment, options?: QueryOptions) =>
        options?.format === 'arrow' ? Table.fromDocuments([]) : []),
    // No database to read facts from: a discovery has nothing to await, and
    // no revision changes what a plan reads.
    discover: overrides?.discover ?? (async (instance) => instance),
    compiler,
    compileStatement: (instance, statement, context = {}, options = {}) =>
      compiledStatement(
        {
          ...compile(
            instance,
            statementQuery(statement),
            filteredLevelContext(context, options.filters ?? NO_FILTERS),
            options,
          ),
          resources: NO_COMPILE_RESOURCES,
        },
        null,
      ),
    setRevision: () => {},
    viewDialect: TEST_VIEW_DIALECT,
    plan: (compiled, target) =>
      compiledPlan(driver, compiled, { regions: statements.regions, target }),
    // The mock reports no plan demand records.
    planDemandTime: () => NO_REPORT_TIME,
    prepare: (compiled, reads, instance, own) =>
      PreparedStatement.prepare(
        { driver, compiler, regions: statements.regions },
        compiled,
        reads,
        instance,
        own,
      ),
    execute: (plan, options = {}) => executePlan(engine, driver, plan, options, statements),
    executeInMemory: (plan, tables, options) =>
      executeInMemoryOnly(engine, plan, tables, options, inMemoryExecutor),
    metadata,
  };
  return engine;
}

/**
 * {@link createMockDBEngine} whose instance statements compile with
 * `compiler`, as a production engine compiles them, so that an instance
 * statement over a view of a table other than the process table keeps its
 * prepared form. Every other statement compiles as the mock engine compiles it.
 */
export function createPreparingMockDBEngine(
  compiler: ViewCompiler = MOCK_COMPILER,
  overrides?: MockDBEngineOverrides,
): DBEngine {
  const engine = createMockDBEngine({ ...overrides, compiler });
  return {
    ...engine,
    compileStatement: (instance, statement, context = {}, options = {}) =>
      statement instanceof InstanceStatement
        ? compiler.compileStatement(instance, statement, context, options)
        : engine.compileStatement(instance, statement, context, options),
  };
}

/**
 * Create a `FrameRuntime` with all methods stubbed out. Individual
 * methods can be overridden via `overrides` for test-specific behavior.
 *
 * ```ts
 * const rt = createMockFrameRuntime({
 *   autocomplete: {
 *     columns: async () => [{ name: 'Duration', type: 'UInt64' }],
 *   },
 * });
 * ```
 */
export function createMockFrameRuntime(
  overrides?: MockFrameRuntimeOverrides,
): FrameRuntime<PageInstanceNode> {
  const view = overrides?.view ?? emptyParameterizedView();

  const metadata: DBViewMetadata = {
    ...emptyMetadata(),
    ...overrides?.metadata,
  };

  const document = overrides?.document ?? EMPTY_DOCUMENT;
  const contextDocuments = overrides?.contextDocuments ?? [];

  // The runtime is synchronous and built over what the test supplied: its
  // statements compile through the compile override, and lookups answer from
  // the metadata.
  const compileViewQuery = overrides?.compileViewQuery;
  const compile: MockCompile | undefined =
    compileViewQuery === undefined
      ? overrides?.engine?.compile
      : (_instance, query, context, options) =>
          compileViewQuery(query, context, options?.relations);
  const engine = createMockDBEngine({
    ...overrides?.engine,
    ...(compile !== undefined && { compile }),
    ...(overrides?.inMemoryExecutor !== undefined && {
      inMemoryExecutor: overrides.inMemoryExecutor,
    }),
    metadata: () => metadata,
  });
  const routeParams = overrides?.routeParams ?? {};
  const frameId = encodeFrameIdSegments(
    resolveFrameLinkTarget(documentIdOrPath(document.path), {
      ...bindingParameters(view.bindings),
      ...routeParams,
    }).segments,
  );
  return {
    engine,
    frame: documentPageInstance({
      document,
      view: new ViewInstanceNode(
        new ViewInvocationNode(view, {
          params: routeParams,
          frameId,
          hostFrameId: overrides?.hostFrameId ?? frameId,
        }),
        null,
        TEST_NODE_HOST,
      ),
      contextDocuments,
      route:
        overrides?.hostFrameId === null
          ? null
          : frameRuntimeRoute({
              routeId: documentIdOrPath(document.path),
              frameId,
              hostFrameId: overrides?.hostFrameId ?? frameId,
              viewSourceId: documentIdOrPath(document.path),
            }),
      stateKey: frameId,
      // The params a render seeds into its context come from the test's resolver (`frameRuntimeResolver`).
      params: {},
    }),
  };
}
