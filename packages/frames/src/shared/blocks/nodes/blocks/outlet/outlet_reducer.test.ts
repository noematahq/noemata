import { EMPTY, of } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { FrameResolver, PageResolution, PageRuntime } from '../../../../db/frame_resolver.ts';
import { fixedPageRuntimeLease } from '../../testing/frame_runtime_resolver.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import { createTemplateRegistry } from '../../../../templates/template_registry.ts';
import { useFrameRuntime } from '../../../runtime/db_runtime_context.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { useRef } from '../../../runtime/hooks/use_ref.ts';
import { elementResult, type Reducer } from '../../../runtime/reducer.ts';
import {
  ROUTE_DESCENT_CONTEXT_KEY,
  type RouteDescentEntry,
} from '../../../runtime/route_context.ts';
import { useFilterContext, type FilterAPI } from '../../../runtime/filter_context.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine } from '../../testing/create_test_engine.ts';
import type { Engine } from '../../../runtime/engine.ts';
import type { Snapshot } from '../../../runtime/snapshot.ts';
import { createMockCommandRunner } from '../../../../commands/testing/mock_command_runner.ts';
import type { MergedDocument } from '../../../../document/merged_document.ts';
import { documentFromDefinition } from '../../../../testing/document_from_definition.ts';

/** What a {@link probeFor} block reports about the scope it rendered in. */
interface Probed {
  runtime?: FrameRuntime;
  filter?: FilterAPI;
  renders: number;
  mounts: number;
  disposes: number;
}

function probed(): Probed {
  return { renders: 0, mounts: 0, disposes: 0 };
}

/**
 * A probe that publishes the runtime and filter scope at its position, and
 * counts its own renders and mounts — so a test can tell a subtree that
 * re-rendered from one that was torn down and rebuilt.
 */
function probeFor(captured: Probed): Reducer {
  return {
    reduce: () => {
      const ref = useRef({ count: 0 });
      ref.current.count += 1;
      captured.renders = ref.current.count;
      captured.runtime = useFrameRuntime();
      captured.filter = useAsyncValue(useFilterContext());
      useEffect(() => {
        captured.mounts += 1;
        return () => {
          captured.disposes += 1;
        };
      }, []);
      return elementResult({ '@element/probe': {} });
    },
  };
}

/** A page document whose body is the given block, at `path`. */
function pageWith(path: string, page: unknown): MergedDocument<'page_definition'> {
  return documentFromDefinition(pageDocumentKind, { title: path, page } as PageDefinition, {
    path,
  });
}

/** A page declaring `sections`, each a title and a block, with an outlet as its body. */
function pageWithSections(
  path: string,
  sections: Record<string, unknown>,
): MergedDocument<'page_definition'> {
  return documentFromDefinition(
    pageDocumentKind,
    {
      title: path,
      routes: {
        children: Object.fromEntries(
          Object.entries(sections).map(([key, block]) => [key, { title: key, block }]),
        ),
      },
      page: { '@block/outlet': {} },
    } as PageDefinition,
    { path },
  );
}

/** A runtime whose document is a page — what a page-served route resolves to. */
function runtimeForPage(path: string, page: unknown): PageRuntime {
  return createMockFrameRuntime({ document: pageWith(path, page) });
}

/**
 * The root a render host mounts: the descent's outermost level as an
 * `@block/frame`, with its page as the child. Being outermost, it opens the
 * filter scope the sections inherit and leaves the descent alone.
 */
function hostRoot(page: unknown) {
  return { '@block/frame': { frame_id: 'hub', block: page } };
}

/**
 * A resolver over fixed runtimes and pages, keyed by route — the shape a
 * `PageRenderHost` has, without a store.
 */
function resolverOver(options: {
  runtimes?: Record<string, PageRuntime>;
  pages?: Record<string, MergedDocument<'page_definition'>>;
}): FrameResolver {
  return {
    commands: createMockCommandRunner(),
    resolve: async (routeId) => {
      const runtime = options.runtimes?.[routeId];
      if (!runtime) {
        throw new Error(`no runtime for "${routeId}"`);
      }
      return fixedPageRuntimeLease(runtime);
    },
    resolvePage: async (routeId): Promise<PageResolution> => {
      const document = options.pages?.[routeId];
      if (!document) {
        throw new Error(`no page for "${routeId}"`);
      }
      return { document, templateRegistry: createTemplateRegistry(document, []) };
    },
    revision$: () => of(0),
    fileChanges$: EMPTY,
  };
}

/** The descent entry naming a section of `hub`. */
function section(key: string): RouteDescentEntry {
  return { frameId: `hub/${key}`, section: key };
}

/** Render `block` with `descent` seeded on the engine root, then settle. */
async function renderDescent(
  engine: Engine,
  block: unknown,
  descent: RouteDescentEntry | null,
): Promise<Snapshot> {
  engine.render(block as Parameters<Engine['render']>[0], {
    extend: { [ROUTE_DESCENT_CONTEXT_KEY]: expr('@expr/literal', descent) },
  });
  await engine.waitUntilSettled();
  return engine.buildSnapshot();
}

describe('@block/outlet', () => {
  test('renders nothing when nothing nests here', async () => {
    const inside = probed();
    const engine = await createTestEngine({ '@block/probe': probeFor(inside) });

    engine.render({ '@block/outlet': {} } as Parameters<Engine['render']>[0]);
    await engine.waitUntilSettled();

    expect(inside.mounts).toBe(0);
  });

  test('renders the section the descent names', async () => {
    const inside = probed();
    const host = runtimeForPage('@frames/hub/index.page.json', {});
    const engine = await createTestEngine(
      { '@block/probe': probeFor(inside) },
      undefined,
      undefined,
      host,
      resolverOver({
        runtimes: { hub: host },
        pages: {
          'hub/cpu': pageWithSections('@frames/hub/index.page.json', {
            cpu: { '@block/probe': {} },
          }),
        },
      }),
    );

    await renderDescent(engine, hostRoot({ '@block/outlet': {} }), section('cpu'));

    expect(inside.mounts).toBe(1);
  });

  test('continues its page frame rather than resolving one of its own', async () => {
    const inside = probed();
    const host = runtimeForPage('@frames/hub/index.page.json', {});
    const engine = await createTestEngine(
      { '@block/probe': probeFor(inside) },
      undefined,
      undefined,
      host,
      resolverOver({
        runtimes: { hub: host },
        pages: {
          'hub/cpu': pageWithSections('@frames/hub/index.page.json', {
            cpu: { '@block/probe': {} },
          }),
        },
      }),
    );

    await renderDescent(engine, hostRoot({ '@block/outlet': {} }), section('cpu'));

    // The same runtime object, so the view compiled once and the section's
    // queries run against its page's runtime rather than a second one.
    expect(inside.runtime).toBe(host);
  });

  test('does not render a nested outlet', async () => {
    const inside = probed();
    const deeper = probed();
    const host = runtimeForPage('@frames/hub/index.page.json', {});
    const engine = await createTestEngine(
      { '@block/probe': probeFor(inside), '@block/deeper': probeFor(deeper) },
      undefined,
      undefined,
      host,
      resolverOver({
        runtimes: { hub: host },
        pages: {
          'hub/cpu': pageWithSections('@frames/hub/index.page.json', {
            cpu: { '@block/fragment': [{ '@block/probe': {} }, { '@block/outlet': {} }] },
          }),
        },
      }),
    );

    await renderDescent(engine, hostRoot({ '@block/outlet': {} }), section('cpu'));

    expect(inside.mounts).toBe(1);
    expect(deeper.mounts).toBe(0);
  });

  test('keeps section subtrees under distinct keys', async () => {
    const host = runtimeForPage('@frames/hub/index.page.json', {});
    const page = pageWithSections('@frames/hub/index.page.json', {
      cpu: { '@block/probe': {} },
      memory: { '@block/probe': {} },
    });
    const cpu = probed();
    const engine = await createTestEngine(
      { '@block/probe': probeFor(cpu) },
      undefined,
      undefined,
      host,
      resolverOver({ runtimes: { hub: host }, pages: { 'hub/cpu': page, 'hub/memory': page } }),
    );

    await renderDescent(engine, hostRoot({ '@block/outlet': {} }), section('cpu'));
    await renderDescent(engine, hostRoot({ '@block/outlet': {} }), section('memory'));

    // The outgoing section was torn down and the incoming one built fresh,
    // rather than re-rendering in place under a shared node id — which is what
    // keeps per-node state (reserved heights, local state) from bleeding across.
    expect({ mounts: cpu.mounts, disposes: cpu.disposes }).toEqual({ mounts: 2, disposes: 1 });
  });
});
