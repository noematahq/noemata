import { describe, expect, test } from 'vitest';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import type { PageRuntime } from '../../db/frame_resolver.ts';
import type { FrameRuntime } from '../../db/frame_runtime.ts';
import { pageDocumentKind } from '../../document/page_document_kind.ts';
import {
  RootFrameContext,
  useFrameRuntime,
  type RootFrame,
} from '../runtime/db_runtime_context.ts';
import { Engine } from '../runtime/engine.ts';
import type { RuntimeError } from '../runtime/engine_errors.ts';
import { createBlockRegistry } from '../registry/create_block_registry.ts';
import { createExpressionRegistry } from '../registry/create_expression_registry.ts';
import { useAsyncValue } from '../runtime/hooks/use_async_value.ts';
import { useOptionalContext } from '../runtime/hooks/use_context.ts';
import { elementResult, type Reducer } from '../runtime/reducer.ts';
import { statementIdentity } from '../runtime/statement_identity.ts';
import { PageRenderHost } from '../../store/page_render_host.ts';
import { documentFromDefinition } from '../../testing/document_from_definition.ts';
import { createFrameFixture } from '../../testing/frame_fixture.ts';
import { seedRootFrame, seedRootFrameRuntime } from './seed_root_frame_runtime.ts';
import { createMockDBEngine, createMockFrameRuntime } from './testing/create_mock_db_runtime.ts';
import { renderAndSettle } from './testing/create_test_engine.ts';
import { staticFrameResolver } from './testing/static_frame_resolver.ts';

/** The runtime of the frame at `checkout`, whose own page is `checkout`. */
function checkoutRuntime(): PageRuntime {
  const definition: PageDefinition = { title: 'Checkout', page: { '@block/fragment': null } };
  return createMockFrameRuntime({
    document: documentFromDefinition(pageDocumentKind, definition, {
      path: '@frames/checkout.page.json',
    }),
  });
}

/** What the probe read on its last render. */
let captured: { root?: RootFrame; runtime?: FrameRuntime } = {};

/** Renders `block` on `engine` and returns the identity a statement of the probe records. */
async function probeIdentity(engine: Engine, block: Parameters<typeof renderAndSettle>[1]) {
  captured = {};
  await renderAndSettle(engine, block);
  return statementIdentity(captured.root, captured.runtime?.frame.route ?? null);
}

const probe: Reducer = {
  reduce: () => {
    captured.root = useAsyncValue(useOptionalContext(RootFrameContext));
    captured.runtime = useFrameRuntime();
    return elementResult({ '@element/probe': {} });
  },
};

/** An engine that serves `checkout` for every frame reference, with nothing seeded. */
function engineServing(checkout: PageRuntime, onError?: (error: RuntimeError) => void): Engine {
  const reducer = createBlockRegistry();
  reducer.register('@block/probe', async () => () => probe);
  return new Engine({
    registries: { reducer, compiler: createExpressionRegistry() },
    frameResolver: staticFrameResolver(async () => checkout),
    ...(onError ? { onError } : {}),
  });
}

describe('seedRootFrame', () => {
  const FRAMED = { '@block/frame': { route: 'checkout', block: { '@block/probe': {} } } };

  test('records the seeded page of a Markdown route over the frame it renders within', async () => {
    const checkout = checkoutRuntime();
    const engine = engineServing(checkout);
    seedRootFrame(engine, {
      route: checkout.frame.route,
      pageId: 'checkout/runbook.md',
      local: false,
    });
    try {
      expect(await probeIdentity(engine, FRAMED)).toEqual(
        expect.objectContaining({
          frameId: 'checkout',
          pageId: 'checkout/runbook.md',
          queryFrameId: 'checkout',
        }),
      );
    } finally {
      engine.dispose();
    }
  });

  test('a frame reference fails on an engine whose host seeded no root', async () => {
    const errors: RuntimeError[] = [];
    const engine = engineServing(checkoutRuntime(), (error) => errors.push(error));
    try {
      captured = {};
      await renderAndSettle(engine, FRAMED);
      expect({
        summaries: [...new Set(errors.map((error) => error.summary))],
        probed: captured.runtime !== undefined,
      }).toEqual({
        summaries: ['Context key "_rootFrame" is not declared in this context or any ancestor'],
        probed: false,
      });
    } finally {
      engine.dispose();
    }
  });

  test('records no page for a screenshot page override', async () => {
    const checkout = checkoutRuntime();
    const engine = engineServing(checkout);
    seedRootFrame(engine, { route: checkout.frame.route, pageId: null, local: false });
    try {
      const identity = await probeIdentity(engine, FRAMED);
      expect({ route: identity.frameId, page: identity.pageId }).toEqual({
        route: 'checkout',
        page: undefined,
      });
    } finally {
      engine.dispose();
    }
  });
});

describe('seedRootFrameRuntime', () => {
  test('keeps a notebook root without a route under a cell that names a frame', async () => {
    const checkout = checkoutRuntime();
    const engine = engineServing(checkout);
    using host = new PageRenderHost(
      (await createFrameFixture({})).store(),
      createMockDBEngine(),
      null,
    );
    seedRootFrameRuntime(engine, await host.standaloneRuntime('notes/latency.md'), {
      route: null,
      pageId: 'notes/latency.md',
      local: false,
    });
    try {
      expect(
        await probeIdentity(engine, {
          '@block/context': { frame: 'checkout', block: { '@block/probe': {} } },
        }),
      ).toEqual({
        pageId: 'notes/latency.md',
        queryRouteId: 'checkout',
        queryFrameId: 'checkout',
        queryFrameDocumentId: 'checkout',
      });
    } finally {
      engine.dispose();
    }
  });
});
