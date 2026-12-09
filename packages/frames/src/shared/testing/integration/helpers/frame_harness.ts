import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { normalizePageContent } from '@noemata/frames/shared/document/page_definition.ts';
import { createTestEngine } from '../../../blocks/nodes/testing/create_test_engine.ts';
import { pageRuntimeWith } from '../../../blocks/nodes/testing/frame_runtime_resolver.ts';
import { staticFrameResolver } from '../../../blocks/nodes/testing/static_frame_resolver.ts';
import type { ExpressionInstanceClass } from '../../../blocks/runtime/expressions/expression_instance.ts';
import type { Engine } from '../../../blocks/runtime/engine.ts';
import type { RuntimeError } from '../../../blocks/runtime/engine_errors.ts';
import type { Reducer } from '../../../blocks/runtime/reducer.ts';
import type { Snapshot } from '../../../blocks/runtime/snapshot.ts';
import { frameRuntime } from '../../../db/frame_runtime.ts';
import { frameRuntimeRoute } from '../../../db/frame_runtime_route.ts';
import type { DBEngine } from '../../../db/db_engine.ts';
import type { FrameResolver, PageRuntime } from '../../../db/frame_resolver.ts';
import type { FrameRouteParams } from '../../../db/frame_route_params.ts';
import { frameParamsContextExtend } from '../../../blocks/frame_params_context.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../blocks/runtime/timerange_context.ts';
import { documentPageInstance } from '../../document_page_instance.ts';
import { TEST_NODE_HOST } from '../../test_node_host.ts';
import { pageOf } from '../../../document/route_document.ts';
import type { FrameFixture } from '../fixtures/frames.ts';
import { WINDOW_END_MS, WINDOW_START_MS } from '../fixtures/clock.ts';
import { frameDocumentKind } from '../../../document/frame_document_kind.ts';
import type { FrameDocumentResolver } from '../../../document/frame_document_resolver.ts';
import type { ViewNode } from '../../../view/model/view_node.ts';
import { FrameViews } from '../../frame_views.ts';
import { viewScopeFor } from '../../../view/model/view_scope.ts';
import { ViewInvocationNode } from '../../../view/model/view_invocation_node.ts';
import type { FrameStore } from '../../../store/frame_store.ts';
import { PageRenderHost } from '../../../store/page_render_host.ts';
import { PROBE_BLOCKS } from '../../../runner/probe_block.ts';
import { createMockCommandRunner } from '../../../commands/testing/mock_command_runner.ts';
import type { ViewDialect } from '../../../view/measure/view_dialect.ts';
import { ViewInstanceNode } from '../../../view/model/view_instance_node.ts';
import type { MergedDocument } from '../../../document/merged_document.ts';
import { documentFromDefinition } from '../../../testing/document_from_definition.ts';

/**
 * Resolver for frames that reference no other frames (the suite's fixtures are
 * self-contained). Fails loudly if a fixture unexpectedly references a frame.
 */
const noopFrameResolver: FrameDocumentResolver = (name: string) => {
  throw new Error(`Unexpected frame reference "${name}" — suite fixtures are self-contained`);
};

/** Parse a definition into a frame document and compile its view for `dialect`. */
async function compileFrame(
  definition: FrameDefinition,
  dialect: ViewDialect,
  resolver: FrameDocumentResolver = noopFrameResolver,
): Promise<{ document: MergedDocument<'frame_definition'>; view: ViewNode }> {
  const document = documentFromDefinition(frameDocumentKind, definition, {
    path: '@frames/integration.frame.json',
  });
  const view = await new FrameViews(resolver, dialect).view(document);
  return { document, view };
}

/** Build a {@link PageRuntime} for a definition against the given engine. */
async function createFrameRuntimeFor(
  dbEngine: DBEngine,
  definition: FrameDefinition,
  resolver?: FrameDocumentResolver,
  params: FrameRouteParams = {},
): Promise<PageRuntime> {
  const { document, view } = await compileFrame(definition, dbEngine.viewDialect, resolver);
  const { scope, values } = viewScopeFor(
    testInterning.cached,
    [document],
    params,
    {},
    {
      frameId: '',
      hostFrameId: '',
    },
  );
  const frame = documentPageInstance({
    document,
    view: new ViewInstanceNode(
      new ViewInvocationNode(view.parameterize(scope), values),
      null,
      TEST_NODE_HOST,
    ),
    contextDocuments: [],
    route: frameRuntimeRoute({
      routeId: 'integration',
      frameId: 'integration',
      hostFrameId: 'integration',
      viewSourceId: 'integration',
    }),
    stateKey: 'integration',
    params,
  });
  return frameRuntime(dbEngine, frame);
}

/**
 * A block-runtime harness bound to a real frame runtime. Drives the
 * {@link Engine} (render → settle → snapshot) and collects any runtime errors
 * so tests can assert a clean render.
 */
export interface FrameHarness {
  readonly blockEngine: Engine;
  readonly runtime: PageRuntime;
  /** Runtime errors surfaced during rendering, in arrival order. */
  readonly errors: RuntimeError[];
  /** Render a block, wait for the engine to settle, and return the snapshot. */
  settle(block: AbstractBlock): Promise<Snapshot>;
  /** Render the fixture's page over the frame's view, settle, and return the snapshot. */
  settlePage(): Promise<Snapshot>;
  /** Re-settle after an out-of-band change (e.g. a context binding write). */
  resettle(): Promise<Snapshot>;
  dispose(): void;
}

export interface FrameHarnessOptions {
  resolver?: FrameDocumentResolver;
  /** Extra block reducers to register (merged with the probe block). */
  extraBlocks?: Record<string, Reducer>;
  /** Extra expression compilers to register. */
  extraExpressions?: Record<string, ExpressionInstanceClass>;
  /**
   * Resolved route params (column → value). Applied to the runtime
   * (auto-WHERE + named binding) and seeded into the rendered block's
   * context as `@expr/literal`s — mirroring the render host, so both the
   * view and block/expression channels see them.
   */
  params?: FrameRouteParams;
  /**
   * Frames embeddable via `@block/frame`, keyed by the concrete
   * `frameId` the block resolves (`id` formatted with its params).
   * Each definition is compiled into its own {@link PageRuntime} on the
   * harness's (query-tracked) engine and served through a {@link FrameResolver}
   * seeded at the engine root, so an embedded subtree round-trips real queries
   * — and re-queries on a host context change settle deterministically.
   */
  embeddedFrames?: Record<string, FrameDefinition>;
}

/**
 * {@link FrameHarnessOptions} plus the page `settlePage` renders. Loosely typed
 * because a fixture's page embeds the test-only `@block/probe`, which is not in
 * the authored `Block` union.
 */
interface HarnessRuntimeOptions extends FrameHarnessOptions {
  page?: AbstractBlock;
}

/**
 * Create a {@link FrameHarness} for a frame definition. The block engine is
 * wired to a {@link PageRuntime} backed by the supplied {@link DBEngine}, so
 * `@expr/query` and friends execute against real ingested data. The
 * `@block/probe` block is always registered for reading expression values.
 */
export async function createFrameHarness(
  dbEngine: DBEngine,
  fixture: FrameFixture,
  options?: FrameHarnessOptions,
): Promise<FrameHarness> {
  const params = options?.params ?? {};
  const runtime = await createFrameRuntimeFor(
    dbEngine,
    fixture.definition,
    options?.resolver,
    params,
  );
  return harnessForRuntime(dbEngine, runtime, params, { ...options, page: fixture.page });
}

/**
 * {@link createFrameHarness} over a route resolved through a {@link FrameStore},
 * so what renders is what the app would render: the `.overrides` overlay merged onto
 * its base, route params bound, and the `@block/use` closure attached. Use it
 * when the subject under test is how the *store* assembles a frame from the
 * workspace, rather than a definition written inline.
 */
export async function createStoreFrameHarness(
  dbEngine: DBEngine,
  store: FrameStore,
  routePath: string,
  options?: Omit<FrameHarnessOptions, 'params' | 'resolver'>,
): Promise<FrameHarness> {
  // Through the production host, not a hand-rolled store → runtime mapping,
  // so "what the app would render" stays true as that mapping evolves. The
  // harness owns the host and the lease on the route until it is disposed.
  using stack = new DisposableStack();
  const host = stack.use(new PageRenderHost(store, dbEngine, createMockCommandRunner()));
  const { runtime } = stack.use(await host.resolve(routePath));
  // The route's page comes from the document the store resolved it to, the same
  // way a render host takes it.
  const page = pageOf(runtime.frame.document);
  const harness = await harnessForRuntime(dbEngine, runtime, runtime.frame.params, {
    ...options,
    page,
  });
  const owned = stack.move();
  return {
    ...harness,
    dispose() {
      harness.dispose();
      owned.dispose();
    },
  };
}

/** The block-runtime wiring both harness constructors share, given a built runtime. */
async function harnessForRuntime(
  dbEngine: DBEngine,
  runtime: PageRuntime,
  params: FrameRouteParams,
  options: HarnessRuntimeOptions | undefined,
): Promise<FrameHarness> {
  const errors: RuntimeError[] = [];

  // Compile any embeddable frames against the same engine and serve them
  // through a resolver keyed by frameId. Built only when a test opts
  // in, so the default path keeps the seeded single-runtime resolver.
  const embeddedDefinitions = options?.embeddedFrames ?? {};
  const embeddedIds = Object.keys(embeddedDefinitions);
  let frameResolver: FrameResolver | undefined;
  if (embeddedIds.length > 0) {
    const runtimes = new Map<string, PageRuntime>(
      await Promise.all(
        embeddedIds.map(async (id): Promise<[string, PageRuntime]> => [
          id,
          await createFrameRuntimeFor(dbEngine, embeddedDefinitions[id], options?.resolver),
        ]),
      ),
    );
    frameResolver = staticFrameResolver(async (routeId, resolvedParams = {}) => {
      const embeddedRuntime = runtimes.get(routeId);
      if (!embeddedRuntime) {
        throw new Error(
          `No embedded frame registered for "${routeId}" (have: ${[...runtimes.keys()].join(', ') || '<none>'})`,
        );
      }
      return pageRuntimeWith(embeddedRuntime, { params: resolvedParams });
    });
  }

  // Seed params into the rendered block's context, mirroring the UI, so
  // `@expr/handlebars` / `{Name:Type}` reads resolve them. No-op when empty.
  const seed = (target: AbstractBlock): AbstractBlock =>
    Object.keys(params).length === 0
      ? target
      : ({
          '@block/context': { extend: frameParamsContextExtend(params), block: target },
        } as AbstractBlock);
  const blockEngine = await createTestEngine(
    { ...PROBE_BLOCKS, ...options?.extraBlocks },
    options?.extraExpressions,
    (error) => {
      errors.push(error as RuntimeError);
    },
    runtime,
    frameResolver,
  );

  /**
   * Wait for the engine to settle and return the snapshot. In-flight queries
   * (including a re-query from a context change, which doesn't suspend its
   * consuming block) hold a zone task via `useExecuteQuery`, so
   * `waitUntilSettled()` waits for them — no query-count bookkeeping needed.
   */
  const settleEngine = async (): Promise<Snapshot> => {
    await blockEngine.waitUntilSettled();
    return blockEngine.buildSnapshot();
  };

  return {
    blockEngine,
    runtime,
    errors,
    async settle(block: AbstractBlock) {
      blockEngine.render(seed(block));
      return settleEngine();
    },
    async settlePage() {
      // Normalize the page (main's @block/page wrapping), seed the canonical
      // window as the ambient `_timerange`, then seed params around it,
      // mirroring the render host. `@block/page` inherits this window instead of
      // seeding its last-15-minutes default, so the fixed-timestamp fixtures
      // (which would fall outside a now-relative default) stay in scope.
      // The only cast: a fixture page is an `AbstractBlock` (see
      // {@link HarnessRuntimeOptions}), which the authored-shape normalizer
      // does not name.
      const page = normalizePageContent(
        options?.page as Parameters<typeof normalizePageContent>[0],
      ) as AbstractBlock;
      const withTimerange = {
        '@block/context': {
          extend: {
            // A writable Subject (like the app's url_state binding), so the
            // page's auto-injected crosshair has a brush target.
            [TIMERANGE_CONTEXT_KEY]: {
              '@expr/state': { defaults: { start: WINDOW_START_MS, end: WINDOW_END_MS } },
            },
          },
          block: page,
        },
      } as AbstractBlock;
      blockEngine.render(seed(withTimerange));
      return settleEngine();
    },
    async resettle() {
      return settleEngine();
    },
    dispose() {
      blockEngine.dispose();
    },
  };
}
