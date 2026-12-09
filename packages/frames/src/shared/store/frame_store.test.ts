import { firstValueFrom, filter } from 'rxjs';
import { describe, it, expect } from 'vitest';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { ALL_FILES } from '@noemata/cwd/file_layer';
import { FileNotFoundError } from '@noemata/cwd/file_system';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { serializeBoundScope } from '../testing/predicate_text.ts';
import { specWhere } from '../testing/compile_view.ts';
import { FrameParamError } from '../document/frame_param_validation.ts';
import { pageOf } from '../document/route_document.ts';
import { createFrameFixture, createMemoryFrameStore } from '../testing/frame_fixture.ts';
import {
  diagnosticIds,
  serializeDiagnostics,
  serializeDiagnosticsById,
} from '../testing/serialize_diagnostics.ts';
import { ALL_CATALOG_FILES } from '../catalog/catalog_filter.ts';
import { NO_CATALOG_PLAN } from '../catalog/catalog_planner.ts';
import { ViewResolutionError } from '../view/resolve/view_resolution_error.ts';
import { TEST_VIEW_DIALECT } from '../testing/test_view_dialect.ts';
import { hostViewInstance } from '../testing/workflow_instance.ts';
import { FRAME_STORE_SCOPE } from './frame_store_scope.ts';
import { FrameStore, type RouteDescent } from './frame_store.ts';
import type { ValidationDiagnostic } from './validation_diagnostics.ts';
import {
  FrameNotFoundError,
  FrameValidationError,
  PageViewSourceError,
} from './frame_store_errors.ts';

/** A page body distinct from {@link EMPTY_PAGE}, so it's identifiable by value. */
const PAGE_CONTENT: Block = { '@block/fragment': [] };

/** Groups a `validateAll` result's errors by id as `pointer message` lines. */
function errorsById(result: { diagnostics: { errors: ValidationDiagnostic[] } }) {
  return serializeDiagnosticsById(result.diagnostics.errors);
}

function makeDefinition(view: ViewDefinition): FrameDefinition {
  return { view };
}

/** A view that imports each of `refs` and takes `tables` from each. */
function viewWithFrameRefs(refs: string[], tables: string[] = []): ViewDefinition {
  return {
    imports: Object.fromEntries(refs.map((ref) => [ref, { tables }])),
    tables: {},
  };
}

async function makeWorkspace(definitions: Record<string, unknown>) {
  const filesByPath: Record<string, unknown> = {};
  for (const [id, definition] of Object.entries(definitions)) {
    filesByPath[`@frames/${id}.frame.json`] = definition;
  }
  return makeWorkspaceFromPaths(filesByPath);
}

async function makeWorkspaceFromPaths(filesByPath: Record<string, unknown>) {
  const files = await createFrameFixture(
    Object.fromEntries(
      Object.entries(filesByPath).map(([path, definition]) => [
        path,
        // A string value is raw file content (e.g. to inject JSONC); else serialize.
        typeof definition === 'string' ? definition : JSON.stringify(definition),
      ]),
    ),
  );
  return {
    workspace: files.directory.select(ALL_FILES),
    files,
    reads: files.reads,
    write: files.write,
  };
}

describe('FrameStore', () => {
  it('resolves one parameterized view per route pattern until a frame of its scope chain changes', async () => {
    const services: FrameDefinition = {
      scope: { params: [{ ServiceName: 'service_name' }] },
      view: { tables: { logs: { table: { from: 'otel_logs' } } } },
    };
    const fixture = await makeWorkspaceFromPaths({
      '@frames/services/{ServiceName}/index.frame.json': services,
      '@frames/other.frame.json': { view: {} },
    });
    const store = fixture.files.store();
    try {
      const first = await store.getRouteInvocation('services/checkout');
      const again = await store.getRouteInvocation('services/checkout');
      const other = await store.getRouteInvocation('services/web');
      await fixture.write('@frames/other.frame.json', JSON.stringify({ view: { tables: {} } }));
      const afterUnrelated = await store.getRouteInvocation('services/checkout');
      await fixture.write(
        '@frames/services/{ServiceName}/index.frame.json',
        JSON.stringify({ ...services, scope: { ...services.scope, where: "service_name != ''" } }),
      );
      const afterChain = await store.getRouteInvocation('services/checkout');
      expect({
        invocation: again === first,
        again: again.parameterized === first.parameterized,
        other: other.parameterized === first.parameterized,
        afterUnrelated: afterUnrelated.parameterized === first.parameterized,
        afterChain: afterChain.parameterized === first.parameterized,
        values: [first.values.params, other.values.params],
        route: first.parameterized.scope.predicates.map(
          (predicate) => testDialect.render(predicate).sql,
        ),
      }).toEqual({
        invocation: false,
        again: true,
        other: true,
        afterUnrelated: true,
        afterChain: false,
        values: [{ ServiceName: 'checkout' }, { ServiceName: 'web' }],
        route: ['service_name = {ServiceName:String}'],
      });
    } finally {
      store.dispose();
    }
  });

  it('checks flat and index paths without reading contents', async () => {
    const fixture = await makeWorkspaceFromPaths({
      '@frames/flat.frame.json': { view: {} },
      '@frames/nested/index.frame.json': { view: {} },
    });
    const store = fixture.files.store();
    try {
      expect(['flat', 'nested', 'missing'].map((id) => store.hasDocument(id))).toEqual([
        true,
        true,
        false,
      ]);
      expect(Object.fromEntries(fixture.reads)).toEqual({});

      await fixture.write('@frames/missing.frame.json', JSON.stringify({ view: {} }));
      expect(store.hasDocument('missing')).toBe(true);
    } finally {
      store.dispose();
    }
  });

  it('keeps catalog plans until a frame file changes', async () => {
    const fixture = await makeWorkspaceFromPaths({ '@frames/flat.frame.json': { view: {} } });
    let plans = 0;
    const store = new FrameStore(fixture.workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: {
        plan: () => {
          plans += 1;
          return Promise.resolve(NO_CATALOG_PLAN);
        },
      },
    });
    const signal = new AbortController().signal;
    try {
      await store.planChanges('workflows', ALL_CATALOG_FILES, signal);
      await store.planChanges('workflows', ALL_CATALOG_FILES, signal);
      const beforeWrite = plans;
      await fixture.write('@frames/flat.frame.json', JSON.stringify({ view: { tables: {} } }));
      await store.planChanges('workflows', ALL_CATALOG_FILES, signal);
      expect({ beforeWrite, afterWrite: plans }).toEqual({ beforeWrite: 1, afterWrite: 2 });
    } finally {
      store.dispose();
    }
  });

  it('compiles a view that has no dependencies', async () => {
    const { workspace } = await makeWorkspace({
      root: makeDefinition({ tables: { requests: { table: {} } } }),
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    const view = await store.getRouteInvocation('root');
    expect([...view.parameterized.relations.keys()]).toEqual(['requests']);
  });

  it('loads the transitive closure of view dependencies', async () => {
    const { workspace, reads } = await makeWorkspace({
      root: makeDefinition(viewWithFrameRefs(['child'], ['requests'])),
      child: makeDefinition({ tables: { requests: { table: {} } } }),
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    const view = await store.getRouteInvocation('root');
    expect([...view.parameterized.relations.keys()]).toEqual(['requests']);
    expect(reads.get('@frames/root.frame.json')).toBe(1);
    expect(reads.get('@frames/child.frame.json')).toBe(1);
  });

  it('loads diamond dependencies only once each', async () => {
    const { workspace, reads } = await makeWorkspace({
      root: makeDefinition(viewWithFrameRefs(['left', 'right'])),
      left: makeDefinition(viewWithFrameRefs(['leaf'])),
      right: makeDefinition(viewWithFrameRefs(['leaf'])),
      leaf: makeDefinition({ tables: { requests: { table: {} } } }),
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    await store.getRouteInvocation('root');
    expect(reads.get('@frames/leaf.frame.json')).toBe(1);
    expect(reads.get('@frames/left.frame.json')).toBe(1);
    expect(reads.get('@frames/right.frame.json')).toBe(1);
  });

  it('throws FrameNotFoundError when the requested id is missing', async () => {
    const { workspace } = await makeWorkspace({});
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    await expect(store.getRouteInvocation('missing')).rejects.toBeInstanceOf(FrameNotFoundError);
  });

  it('throws FrameNotFoundError when a transitive dependency is missing', async () => {
    const { workspace } = await makeWorkspace({
      root: makeDefinition(viewWithFrameRefs(['absent'])),
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    await expect(store.getRouteInvocation('root')).rejects.toBeInstanceOf(FrameNotFoundError);
  });

  it('rejects a self-cycle at the import', async () => {
    const { workspace } = await makeWorkspace({
      root: makeDefinition(viewWithFrameRefs(['root'])),
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    const error = await store.getRouteInvocation('root').catch((error: unknown) => error);
    expect({
      error,
      pointer: ViewResolutionError.is(error) ? error.pointer : undefined,
    }).toMatchObject({
      error: { detail: { kind: 'cyclic_frame', frame: 'root', path: ['root', 'root'] } },
      pointer: '/view/imports/root',
    });
  });

  it('rejects a multi-step cycle at the import that closes it', async () => {
    const { workspace } = await makeWorkspace({
      a: makeDefinition(viewWithFrameRefs(['b'])),
      b: makeDefinition(viewWithFrameRefs(['c'])),
      c: makeDefinition(viewWithFrameRefs(['a'])),
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    await expect(store.getRouteInvocation('a')).rejects.toMatchObject({
      constructor: ViewResolutionError,
      detail: { kind: 'failed_import', frame: 'b' },
      cause: {
        detail: { kind: 'failed_import', frame: 'c' },
        cause: { detail: { kind: 'cyclic_frame', frame: 'a', path: ['c', 'a', 'b', 'c'] } },
      },
    });
  });

  it('rejects a cycle between frames on different import paths without waiting on itself', async () => {
    const { workspace } = await makeWorkspace({
      root: makeDefinition(viewWithFrameRefs(['a', 'b'])),
      a: makeDefinition(viewWithFrameRefs(['b'])),
      b: makeDefinition(viewWithFrameRefs(['a'])),
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    await expect(store.getViewNode('root')).rejects.toThrow(
      'Imported view "b" does not build: Cyclic frame reference for "a" via b -> a -> b',
    );
    // The dependency walk visits each frame once, so it settles on the cycle too.
    expect([...(await store.getRouteDependencies('root'))].sort()).toEqual([
      '?hosted-resources:a',
      '?hosted-resources:b',
      '?hosted-resources:root',
      '@frames/a.frame.json',
      '@frames/b.frame.json',
      '@frames/root.frame.json',
      '@frames/root.page.json',
      '@frames/root/index.page.json',
    ]);
  }, 2_000);

  it('reuses cached documents across repeated view resolutions', async () => {
    const { workspace, reads } = await makeWorkspace({
      root: makeDefinition({ tables: { requests: { table: {} } } }),
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    await store.getRouteInvocation('root');
    await store.getRouteInvocation('root');
    expect(reads.get('@frames/root.frame.json')).toBe(1);
  });

  it('shares the document cache between view and template registry loads', async () => {
    const { workspace, reads } = await makeWorkspace({
      root: makeDefinition({ tables: { requests: { table: {} } } }),
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    await store.getRouteInvocation('root');
    await store.getTemplateRegistry('root');
    expect(reads.get('@frames/root.frame.json')).toBe(1);
  });

  it('dedupes concurrent loads of the same frame', async () => {
    const { workspace, reads } = await makeWorkspace({
      root: makeDefinition({ tables: { requests: { table: {} } } }),
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    await Promise.all([store.getRouteInvocation('root'), store.getRouteInvocation('root')]);
    expect(reads.get('@frames/root.frame.json')).toBe(1);
  });

  it('leaves schema validation to validateAll: a view resolves over frames that fail it', async () => {
    // An unknown top-level property fails the schema check, and the view still compiles.
    const { workspace } = await makeWorkspace({
      root: { ...makeDefinition(viewWithFrameRefs(['child'])), extra: true },
      child: { ...makeDefinition({ tables: { requests: { table: {} } } }), extra: true },
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    await expect(store.getRouteInvocation('root')).resolves.toBeDefined();
    expect(errorsById(await store.validateAll())).toEqual({
      child: ['/ Unexpected property "extra"'],
      root: ['/ Unexpected property "extra"'],
    });
  });

  it('refuses a workflow view whose frames fail their schema', async () => {
    const { workspace } = await makeWorkspaceFromPaths({
      '@frames/root.frame.json': makeDefinition(viewWithFrameRefs(['child'])),
      '@frames/child.frame.json': {
        ...makeDefinition({ tables: { requests: { table: {} } } }),
        extra: true,
      },
      '@frames/root.workflows.json': { workflows: {} },
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    const error = await hostViewInstance(store, '@frames/root.workflows.json').catch((e) => e);
    expect(FrameValidationError.is(error) && error.id).toBe('child');
  });

  describe('validateAll', () => {
    it('returns an empty map when every frame is valid', async () => {
      const { workspace } = await makeWorkspace({
        a: makeDefinition({ tables: { requests: { table: {} } } }),
        b: makeDefinition({ tables: { logs: { table: {} } } }),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(result.ok).toBe(true);
      expect(result.diagnostics.errors).toEqual([]);
    });

    it('reports only the parse error of a truncated file, only the schema issues of a view that fails the schema, and view errors beside other issues', async () => {
      const { workspace } = await makeWorkspace({
        truncated: '{ "view": { "tables": \n',
        viewless: { view: {} },
        commented:
          '{\n  // a note\n  "view": { "imports": { "missing": { "tables": [] } }, "tables": {} }\n}',
        misspelled: { titel: 'Hosts', view: { imports: { missing: { tables: [] } }, tables: {} } },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const { diagnostics } = await store.validateAll();
      expect(serializeDiagnostics(diagnostics.errors)).toEqual([
        '@frames/commented.frame.json:1:1 / Comments and trailing commas are not supported (InvalidCommentToken at line 2, column 3)',
        '@frames/commented.frame.json:3:37 /view/imports/missing Frame "missing" not found',
        '@frames/misspelled.frame.json:1:1 / Unexpected property "titel"',
        '@frames/misspelled.frame.json:1:47 /view/imports/missing Frame "missing" not found',
        '@frames/truncated.frame.json:1:1 / The file ends before its JSON value is complete (ValueExpected at line 2, column 1)',
        '@frames/viewless.frame.json:1:9 /view Instance does not have required property "tables".',
      ]);
    });

    it('locates a view error at the entry it applies to, and an import of a failing view at the import', async () => {
      const { workspace } = await makeWorkspace({
        child: makeDefinition({
          tables: { logs: { table: { from: 'otel_logs', with: { Sev: 'SeverityText' } } } },
        }),
        root: makeDefinition({
          imports: { child: { tables: ['logs'] } },
          tables: { errors: { table: { from: 'logs', with: { Sev: "'x'" } } } },
        }),
        listing: makeDefinition({ imports: { child: { tables: ['nope'] } }, tables: {} }),
        importer: makeDefinition({ imports: { root: { tables: [] } }, tables: {} }),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const { diagnostics } = await store.validateAll();
      const redefined =
        'Table "errors" defines scalar "Sev", which the table it derives from already defines. ' +
        'A derived table adds scalars and never redefines one.';
      expect(serializeDiagnostics(diagnostics.errors)).toEqual([
        `@frames/importer.frame.json:1:28 /view/imports/root Imported view "root" does not build: ${redefined}`,
        '@frames/listing.frame.json:1:40 /view/imports/child/tables/0 Frame "child" does not export table "nope"',
        `@frames/root.frame.json:1:107 /view/tables/errors/table/with/Sev ${redefined}`,
      ]);
    });

    describe('warnings', () => {
      const scopedPair: ViewDefinition = {
        tables: {
          otel_metrics_sum: { table: { where: "ServiceName = 'collector'" } },
          host_process_metrics: { table: { from: 'otel_metrics_sum' } },
        },
      };

      it('flags a sibling-CTE capture pair as a non-fatal warning', async () => {
        const { workspace } = await makeWorkspace({ host: makeDefinition(scopedPair) });
        const store = new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        });

        const result = await store.validateAll();
        // A warning must never fail the run.
        expect(result.ok).toBe(true);
        expect(result.diagnostics.errors).toEqual([]);
        expect(serializeDiagnosticsById(result.diagnostics.warnings)).toEqual({
          host: [
            expect.stringContaining(
              '/view/tables/host_process_metrics Alias "host_process_metrics" reads the physical table "otel_metrics_sum", which is itself a scoped view alias here',
            ),
          ],
        });
      });

      it('leaves warnings empty for views without the pair', async () => {
        const { workspace } = await makeWorkspace({
          a: makeDefinition({ tables: { requests: { table: {} } } }),
          // The recommended bare-base + renaming decoupling is not a hazard.
          b: makeDefinition({
            tables: {
              otel_logs: { table: {} },
              errors: { table: { from: 'otel_logs', where: 'x = 1' } },
            },
          }),
        });
        const store = new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        });

        const result = await store.validateAll();
        expect(result.ok).toBe(true);
        expect(result.diagnostics.warnings).toEqual([]);
      });

      it('warns the consumer that assembles the pair, not the imported source alone', async () => {
        const { workspace } = await makeWorkspace({
          collector: makeDefinition({
            tables: { otel_metrics_sum: { table: { where: "ServiceName = 'collector'" } } },
          }),
          host: makeDefinition({
            imports: { collector: { tables: ['otel_metrics_sum'] } },
            tables: { host_process_metrics: { table: { from: 'otel_metrics_sum' } } },
          }),
        });
        const store = new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        });

        const result = await store.validateAll();
        expect(result.ok).toBe(true);
        expect(serializeDiagnosticsById(result.diagnostics.warnings)).toEqual({
          host: [
            expect.stringContaining(
              '/view/tables/host_process_metrics Alias "host_process_metrics" reads the physical table "otel_metrics_sum", which is itself a scoped view alias here',
            ),
          ],
        });
      });
    });

    describe('only', () => {
      it('validates only the selected paths but still resolves unmatched transitive deps', async () => {
        const { workspace } = await makeWorkspaceFromPaths({
          // `root` depends on `child` via a view ref; `broken` is unrelated and invalid.
          '@frames/root.frame.json': makeDefinition(viewWithFrameRefs(['child'])),
          '@frames/child.frame.json': makeDefinition({ tables: { requests: { table: {} } } }),
          '@frames/broken.frame.json': { view: 42 },
        });
        const store = new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        });

        const selected = await store.validateAll({ only: new Set(['@frames/root.frame.json']) });
        // `root` compiled, which can only happen if `child` resolved from the full
        // tree even though it sits outside the selection.
        expect(selected.ok).toBe(true);
        expect(selected.matched).toBe(1);

        const all = await store.validateAll();
        expect(all.ok).toBe(false);
        expect(diagnosticIds(all.diagnostics.errors)).toEqual(['broken']);
      });

      it('reports only errors for the selected paths', async () => {
        const { workspace } = await makeWorkspaceFromPaths({
          // Both frames are invalid, so a frame appears in the report iff selected.
          '@frames/services/checkout.frame.json': { view: 42 },
          '@frames/hosts/web.frame.json': { view: 42 },
        });
        const store = new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        });

        const one = await store.validateAll({
          only: new Set(['@frames/services/checkout.frame.json']),
        });
        expect(diagnosticIds(one.diagnostics.errors)).toEqual(['services/checkout']);
        expect(one.matched).toBe(1);
      });

      it('resolves a link to a section of a page outside the selection, reading only that page', async () => {
        const { workspace, reads } = await makeWorkspaceFromPaths({
          '@frames/other/index.frame.json': makeDefinition({ tables: { requests: { table: {} } } }),
          '@frames/other/index.page.json': { page: { '@block/text': 'Other' } },
          '@frames/svc/index.frame.json': makeDefinition({ tables: { requests: { table: {} } } }),
          '@frames/svc/index.page.json': {
            routes: {
              default: 'overview',
              children: {
                overview: { title: 'Overview', '@block/text': 'Overview' },
                merges: { title: 'Merges', '@block/text': 'Merges' },
              },
            },
            page: { '@block/outlet': {} },
          },
          '@frames/svc/cards.templates.json': {
            templates: {
              blocks: {
                merges_link: {
                  reference: {
                    '@block/link': { route: { route: 'svc/merges', text: 'Merges' } },
                  },
                },
                merges_prose: { reference: { '@block/md': 'See [merges](frame:svc/merges).' } },
              },
            },
          },
        });
        const store = new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        });

        const result = await store.validateAll({
          only: new Set(['@frames/svc/cards.templates.json']),
        });
        expect(result.diagnostics.errors).toEqual([]);
        expect(reads.get('@frames/svc/index.page.json')).toBe(1);
        expect(reads.has('@frames/other/index.page.json')).toBe(false);
      });

      it('selects nothing for a path not in the tree', async () => {
        const { workspace } = await makeWorkspaceFromPaths({
          '@frames/services/checkout.frame.json': { view: { tables: {} } },
        });
        const store = new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        });

        const none = await store.validateAll({ only: new Set(['@frames/nope.frame.json']) });
        expect(none.matched).toBe(0);
        expect(none.ok).toBe(true);
        expect(none.diagnostics.errors).toEqual([]);
      });

      it('selects frames, pages, and templates by path', async () => {
        const { workspace } = await makeWorkspaceFromPaths({
          '@frames/services/index.frame.json': makeDefinition({
            tables: { requests: { table: {} } },
          }),
          '@frames/services/overview.page.json': { title: 'Page', page: PAGE_CONTENT },
          '@frames/services/buttons.templates.json': { templates: {} },
        });
        const store = new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        });

        const pageOnly = await store.validateAll({
          only: new Set(['@frames/services/overview.page.json']),
        });
        expect(pageOnly.matched).toBe(1);

        const all3 = await store.validateAll({
          only: new Set([
            '@frames/services/index.frame.json',
            '@frames/services/overview.page.json',
            '@frames/services/buttons.templates.json',
          ]),
        });
        expect(all3.matched).toBe(3);
      });
    });

    it('rejects a frame with JSONC comments (authored docs must be strict JSON)', async () => {
      const valid = makeDefinition({ tables: { logs: { table: {} } } });
      const commented = JSON.stringify(valid, null, 2).replace('{', '{\n  // not strict JSON\n');
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/commented.frame.json': commented,
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(result.ok).toBe(false);
      expect(errorsById(result)).toEqual({
        commented: [
          '/ Comments and trailing commas are not supported (InvalidCommentToken at line 2, column 3)',
        ],
      });
    });

    it('records errors per frame', async () => {
      const { workspace } = await makeWorkspace({
        good: makeDefinition({ tables: { requests: { table: {} } } }),
        bad: { view: { tables: {} }, nope: 1 },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(result.ok).toBe(false);
      expect(errorsById(result)).toEqual({
        bad: ['/ Unexpected property "nope"'],
      });
    });

    it('reports issues on every broken frame, not just the first', async () => {
      const { workspace } = await makeWorkspace({
        a: { view: 42 }, // not a view
        b: { view: 42 }, // not a view
        good: makeDefinition({ tables: { requests: { table: {} } } }),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(diagnosticIds(result.diagnostics.errors)).toEqual(['a', 'b']);
    });

    it('flags a declared param with no matching {segment}', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/index.frame.json': {
          scope: { params: ['ServiceName'] },
          view: { tables: { requests: { table: {} } } },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(errorsById(result)).toEqual({
        services: [
          '/scope/params/0 Parameter "ServiceName" has no matching {ServiceName} segment introduced by this frame',
        ],
      });
    });

    it('flags a param a list declares twice, and points each issue at its entry', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/{ServiceName}/index.frame.json': {
          scope: { params: ['ServiceName', { ServiceName: 'service_name' }, 'Extra'] },
          view: { tables: { requests: { table: {} } } },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(errorsById(result)).toEqual({
        'services/{ServiceName}': [
          '/scope/params Parameter "ServiceName" is declared twice',
          '/scope/params/2 Parameter "Extra" has no matching {Extra} segment introduced by this frame',
        ],
      });
    });

    it('flags a {segment} that is not declared in params', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/{ServiceName}/index.frame.json': {
          view: { tables: { requests: { table: {} } } },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(errorsById(result)).toEqual({
        'services/{ServiceName}': [
          '/scope/params Path segment "{ServiceName}" is not declared in this frame\'s scope.params',
        ],
      });
    });

    it('accepts a frame whose declared param matches its {segment}', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/{ServiceName}/index.frame.json': {
          scope: { params: ['ServiceName'] },
          view: { tables: { requests: { table: {} } } },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(result.diagnostics.errors).toEqual([]);
    });

    it('resolves the shared scope of a route from frames whose route binds no param', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/index.frame.json': {
          scope: { where: "ServiceNamespace = 'shop'" },
          view: { tables: { services: { table: {} } } },
        },
        '@frames/services/{ServiceName}/index.frame.json': {
          scope: {
            params: ['ServiceName'],
            where: 'has(mapValues(ResourceAttributes), {ServiceName:String})',
          },
          view: { tables: { spans: { table: {} } } },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const { view, equals } = await store.resolveSharedView(
        'services/{ServiceName}',
        'services/{ServiceName}',
      );
      expect({
        ...serializeBoundScope({ scope: view.parameterized.scope, values: view.values }),
        equals,
      }).toEqual({
        params: {},
        bindings: {},
        where: ["ServiceNamespace = 'shop'"],
        frameId: 'services/%7BServiceName%7D',
        hostFrameId: 'services',
        equals: {},
      });
    });

    it('flags ambiguous dynamic siblings', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/{ServiceName}/index.frame.json': {
          scope: { params: ['ServiceName'] },
          view: { tables: { requests: { table: {} } } },
        },
        '@frames/services/{ServiceId}/index.frame.json': {
          scope: { params: ['ServiceId'] },
          view: { tables: { requests: { table: {} } } },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(errorsById(result)).toEqual({
        'services/{ServiceId}': [
          '/ Ambiguous dynamic segments under one parent: {ServiceName} and {ServiceId}',
        ],
      });
    });

    it('flags a frame defined twice via flat and index forms', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services.frame.json': {
          view: { tables: { requests: { table: {} } } },
        },
        '@frames/services/index.frame.json': {
          view: { tables: { requests: { table: {} } } },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(errorsById(result)).toEqual({
        services: [
          '/ Frame "services" is defined twice (flat and index forms): @frames/services.frame.json, @frames/services/index.frame.json',
        ],
      });
    });

    it('flags a param already bound by an ancestor frame', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/{ServiceName}/index.frame.json': {
          scope: { params: ['ServiceName'] },
          view: { tables: { requests: { table: {} } } },
        },
        '@frames/services/{ServiceName}/dup/{ServiceName}/index.frame.json': {
          scope: { params: ['ServiceName'] },
          view: { tables: { requests: { table: {} } } },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(errorsById(result)).toEqual({
        'services/{ServiceName}/dup/{ServiceName}': [
          '/scope/params/0 Parameter "ServiceName" is already bound by an ancestor frame',
        ],
      });
    });

    it('records a load error (without crashing route validation) for a malformed frame file', async () => {
      // A malformed `.frame.json` is still a node in the route trie (the trie
      // is built from paths, not contents), so route validation must tolerate
      // its document failing to load rather than throwing.
      const files = new Map<string, string>([
        ['@frames/services/{ServiceName}/index.frame.json', '{ not valid json'],
      ]);
      const store = await createMemoryFrameStore(Object.fromEntries(files));

      const result = await store.validateAll();
      expect(result.ok).toBe(false);
      expect(errorsById(result)).toEqual({
        'services/{ServiceName}': [
          '/scope/params Path segment "{ServiceName}" is not declared in this frame\'s scope.params',
          '/ The file is not valid JSON (InvalidSymbol at line 1, column 3)',
        ],
      });
    });
  });

  describe('getViewNode', () => {
    const FRAME = '@frames/services/index.frame.json';
    const SPANS: ViewDefinition = {
      tables: { spans: { table: { from: 'traces', timestamp: 'Timestamp' } } },
    };

    it('compiles a view once per revision, however many callers ask for it', async () => {
      const { workspace } = await makeWorkspaceFromPaths({ [FRAME]: makeDefinition(SPANS) });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const first = await store.getViewNode('services');
      expect(await store.getViewNode('services')).toBe(first);
    });

    it('shares one compile between concurrent callers', async () => {
      const { workspace } = await makeWorkspaceFromPaths({ [FRAME]: makeDefinition(SPANS) });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const [first, second] = await Promise.all([
        store.getViewNode('services'),
        store.getViewNode('services'),
      ]);
      expect(second).toBe(first);
    });

    it('resolves the view again once an edit has invalidated the store', async () => {
      const { files, write } = await makeWorkspaceFromPaths({ [FRAME]: makeDefinition(SPANS) });
      const store = files.store();
      const before = await store.getViewNode('services');

      await write(
        FRAME,
        JSON.stringify(
          makeDefinition({
            tables: { logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } } },
          }),
        ),
      );

      const after = await store.getViewNode('services');
      expect(after).not.toBe(before);
      expect(Object.keys(after.document.definition.view.tables ?? {})).toEqual(['logs']);
    });

    it('does not hold on to a failed compile', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        [FRAME]: makeDefinition(viewWithFrameRefs(['missing'])),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const first = store.getViewNode('services');
      await expect(first).rejects.toThrow();
      // The retry runs the compiler again rather than replaying the rejection,
      // so a caller retrying a fixed frame is not stuck on the old failure.
      const second = store.getViewNode('services');
      await expect(second).rejects.toThrow();
      expect(second).not.toBe(first);
    });

    it('gives the frame two frames import one view, held in both importers', async () => {
      const { workspace } = await makeWorkspace({
        a: makeDefinition(viewWithFrameRefs(['spans'], ['spans'])),
        b: makeDefinition(viewWithFrameRefs(['spans'], ['spans'])),
        spans: makeDefinition(SPANS),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const [a, b, spans] = await Promise.all(
        ['a', 'b', 'spans'].map((id) => store.getViewNode(id)),
      );
      expect({
        a: a!.imports.get('spans') === spans,
        b: b!.imports.get('spans') === spans,
        bases: [a!, b!].map(
          (importer) => importer.relations.get('spans')?.base === spans!.relations.get('spans'),
        ),
        definition: spans!.body.definition === spans!.document.definitionNode.view,
      }).toEqual({ a: true, b: true, bases: [true, true], definition: true });
    });

    it("gives a local frame that imports a shared frame the shared store's view", async () => {
      const { files } = await makeWorkspaceFromPaths({
        '@frames/ben.local/index.frame.json': makeDefinition(
          viewWithFrameRefs(['spans'], ['spans']),
        ),
        '@frames/shared.frame.json': makeDefinition(viewWithFrameRefs(['spans'], ['spans'])),
        '@frames/spans.frame.json': makeDefinition(SPANS),
      });
      const store = files.store();

      const [local, shared, spans] = await Promise.all([
        store.getViewNode('ben.local'),
        store.getViewNode('shared'),
        store.shared.getViewNode('spans'),
      ]);
      expect({
        local: local.imports.get('spans') === spans,
        shared: shared === (await store.shared.getViewNode('shared')),
        same: (await store.getViewNode('spans')) === spans,
      }).toEqual({ local: true, shared: true, same: true });
    });

    it('compiles an importer again when the other candidate path of an import is created', async () => {
      const { files, write } = await makeWorkspaceFromPaths({
        '@frames/root.frame.json': makeDefinition(viewWithFrameRefs(['logs'], ['spans'])),
        '@frames/logs/index.frame.json': makeDefinition(SPANS),
      });
      const store = files.store();
      const before = await store.getViewNode('root');

      // The flat form takes precedence over the `index` form.
      await write(
        '@frames/logs.frame.json',
        JSON.stringify(makeDefinition({ tables: { spans: { table: { from: 'otel_spans' } } } })),
      );

      const after = await store.getViewNode('root');
      expect({
        before: before.relations.get('spans')?.table,
        after: after.relations.get('spans')?.table,
        imported: after.closure.get('logs')?.document.path,
      }).toEqual({ before: 'traces', after: 'otel_spans', imported: '@frames/logs.frame.json' });
    });
  });

  describe('route resolution', () => {
    function frameWithTable(table: string, paramCols?: string[]): FrameDefinition {
      return {
        ...(paramCols ? { scope: { params: paramCols } } : {}),
        view: { tables: { [table]: { table: {} } } },
      };
    }

    it('resolves a static frame with no params', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/index.frame.json': frameWithTable('requests'),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const {
        page: {
          invocation,
          params,
          route: { frameId },
        },
        breadcrumbs,
      } = await store.resolveView('services');
      expect([...invocation.parameterized.relations.keys()]).toEqual(['requests']);
      expect(frameId).toBe('services');
      expect(params).toEqual({});
      expect(invocation.values.params).toEqual({});
      expect(breadcrumbs).toEqual([]);
    });

    it('binds a dynamic segment as a path param and renders the leaf', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/index.frame.json': frameWithTable('services_table'),
        '@frames/services/{ServiceName}/index.frame.json': frameWithTable('service_detail', [
          'ServiceName',
        ]),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const {
        page: {
          invocation,
          params,
          route: { frameId },
        },
        breadcrumbs,
      } = await store.resolveView('services/checkout');
      expect([...invocation.parameterized.relations.keys()]).toEqual(['service_detail']);
      expect(frameId).toBe('services/checkout');
      expect(params).toEqual({ ServiceName: 'checkout' });
      expect(invocation.values.params).toEqual({
        ServiceName: 'checkout',
      });
      // The parent `services` crumb links to the generic page (no param bound
      // yet at that level).
      expect(breadcrumbs.map((b) => b.frameId)).toEqual(['services']);
      expect(breadcrumbs[0]!.params).toEqual({});
    });

    // The id `resolveView` reports is what the app hands to hrefs, recents, the
    // agent panel's current view, and a notebook `frame` fence — so it has to be
    // routable back to the same frame. A param value containing a `/` is the case
    // that catches a raw join anywhere along the route.
    it('reports a routable frame id for a slash-bearing param value', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/index.frame.json': frameWithTable('services_table'),
        '@frames/services/{ServiceName}/index.frame.json': frameWithTable('service_detail', [
          'ServiceName',
        ]),
        '@frames/services/{ServiceName}/operations/{Operation}/index.frame.json': frameWithTable(
          'operation_detail',
          ['ServiceName', 'Operation'],
        ),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const routeId = 'services/checkout/operations/oteldemo.CheckoutService%2FPlaceOrder';
      const {
        page: {
          params,
          route: { frameId },
        },
        breadcrumbs,
      } = await store.resolveView(routeId);

      expect(frameId).toBe(routeId);
      expect(params).toEqual({
        ServiceName: 'checkout',
        Operation: 'oteldemo.CheckoutService/PlaceOrder',
      });
      expect(breadcrumbs.map((b) => b.frameId)).toEqual(['services', 'services/checkout']);
      // Feeding the reported id back in resolves the same frame — the property
      // every consumer of `frameId` relies on.
      expect((await store.resolveView(frameId)).page.params).toEqual(params);
    });

    it('merges a declared query param but keeps it out of the view param bindings', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/{ServiceName}/index.frame.json': frameWithTable('service_detail', [
          'ServiceName',
          'env',
        ]),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const {
        page: { invocation, params },
      } = await store.resolveView('services/checkout', {
        env: 'prod',
      });
      expect(params).toEqual({ env: 'prod', ServiceName: 'checkout' });
      // Only the path param is bound to the view; the declared query param `env`
      // reaches the page through the seeded block context, not a `{ param }`
      // binding.
      expect(invocation.values.params).toEqual({
        ServiceName: 'checkout',
      });
    });

    it('drops undeclared query params (url_state view state) from frame params', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/{ServiceName}/index.frame.json': frameWithTable('service_detail', [
          'ServiceName',
        ]),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const {
        page: { params },
      } = await store.resolveView('services/checkout', {
        tab: 'endpoints',
        'bg.from': 'now-15m',
      });
      // `tab` / `bg.from` are `@expr/url_state` view state, not declared params,
      // so they stay in the URL for the bindings to read and never become frame
      // params.
      expect(params).toEqual({ ServiceName: 'checkout' });
    });

    it('prefers a static override but still binds the dynamic param', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/{ServiceName}/index.frame.json': frameWithTable('dynamic_t', [
          'ServiceName',
        ]),
        '@frames/services/checkout/index.frame.json': frameWithTable('checkout_t'),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const {
        page: {
          invocation,
          params,
          route: { frameId },
        },
      } = await store.resolveView('services/checkout');
      expect([...invocation.parameterized.relations.keys()]).toEqual(['checkout_t']);
      expect(frameId).toBe('services/checkout');
      expect(params).toEqual({ ServiceName: 'checkout' });
    });

    it('throws FrameNotFoundError for an unmatched route', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/index.frame.json': frameWithTable('requests'),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      await expect(store.resolveView('unknown')).rejects.toBeInstanceOf(FrameNotFoundError);
    });

    it('throws FrameParamError when a required param is missing', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/dash/index.frame.json': {
          scope: { params: ['Env'] },
          view: { tables: { requests: { table: {} } } },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      await expect(store.resolveView('dash')).rejects.toBeInstanceOf(FrameParamError);
    });

    it('points the param error at the declaring document and scope.params entry', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/dash/index.frame.json': {
          scope: { params: ['Env'] },
          view: { tables: { requests: { table: {} } } },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const error = await store.resolveView('dash').catch((e: unknown) => e);
      expect(FrameParamError.is(error)).toBe(true);
      const issue = (error as FrameParamError).issues[0]!;
      expect(issue).toMatchObject({
        name: 'Env',
        kind: 'required_missing',
        source: { documentPath: '@frames/dash/index.frame.json', pointer: '/scope/params/0' },
      });
      // The pointer resolved to a concrete source line, surfaced in the message.
      expect(issue.source?.line).toBeGreaterThan(0);
      expect((error as FrameParamError).message).toContain('at @frames/dash/index.frame.json:');
    });

    it('walks view-graph refs from the matched leaf', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/{ServiceName}/index.frame.json': {
          scope: { params: ['ServiceName'] },
          view: { imports: { shared: { tables: ['shared_table'] } }, tables: {} },
        },
        '@frames/shared.frame.json': frameWithTable('shared_table'),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const {
        page: { invocation },
      } = await store.resolveView('services/foo');
      expect([...invocation.parameterized.relations.keys()]).toEqual(['shared_table']);
    });

    it('builds a template registry from the matched leaf', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/{ServiceName}/index.frame.json': {
          scope: { params: ['ServiceName'] },
          view: { tables: { requests: { table: {} } } },
          templates: {
            blocks: { leaf_t: { reference: { '@block/fragment': null } } },
          },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const registry = await store.getTemplateRegistry('services/checkout');
      expect(registry.get('#/block/leaf_t')).toBeDefined();
    });

    it('resolves a literal segment interleaved between params', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/index.frame.json': frameWithTable('service_list'),
        '@frames/services/{ServiceName}/index.frame.json': frameWithTable('service_rows', [
          'ServiceName',
        ]),
        '@frames/services/{ServiceName}/trace/{TraceId}/index.frame.json': frameWithTable('spans', [
          'TraceId',
        ]),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const resolved = await store.resolveView('services/payments/trace/abc123');
      expect(resolved.page.route.frameId).toBe('services/payments/trace/abc123');
      expect(resolved.page.params).toEqual({ ServiceName: 'payments', TraceId: 'abc123' });
      expect([...resolved.page.invocation.parameterized.relations.keys()]).toEqual(['spans']);
      // `trace` is a namespace node with no frame file → not a breadcrumb.
      expect(resolved.breadcrumbs.map((b) => b.frameId)).toEqual(['services', 'services/payments']);
      expect(resolved.breadcrumbs.at(-1)!.params).toEqual({ ServiceName: 'payments' });
    });

    it('merges declared explicit params, with path params winning on conflict', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/index.frame.json': frameWithTable('service_list'),
        '@frames/services/{ServiceName}/index.frame.json': frameWithTable('service_rows', [
          'ServiceName',
          'extra',
        ]),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const resolved = await store.resolveView('services/payments', {
        ServiceName: 'ignored',
        extra: 'kept',
      });
      expect(resolved.page.params).toEqual({ ServiceName: 'payments', extra: 'kept' });
    });

    it('scopes the view to the route: declared columns, inherited scope.where, opt-outs', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/hosts/{HostName}/index.frame.json': {
          scope: {
            params: { HostName: 'host_name' },
            where: 'has(mapValues(ResourceAttributes), {HostName:String})',
          },
          view: { tables: { metrics: { table: {} } } },
        },
        '@frames/hosts/{HostName}/processes/{Pid}/index.frame.json': {
          scope: { params: ['Pid'] },
          view: {
            tables: {
              processes: { table: {} },
              capacity: { table: { where: 'IsCapacity', disable_auto_scope: true } },
            },
          },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const {
        page: { invocation },
      } = await store.resolveView('hosts/node-1/processes/42');
      expect(
        Object.fromEntries(
          [...invocation.parameterized.relations.keys()].map((id) => [
            id,
            testDialect.render(specWhere(invocation.parameterized, id)!),
          ]),
        ),
      ).toEqual({
        processes: {
          sql: 'host_name = {HostName:String} AND Pid = {Pid:String} AND has(mapValues(ResourceAttributes), {HostName:String})',
        },
        capacity: { sql: 'IsCapacity' },
      });
    });

    it('throws FrameNotFoundError for a namespace node with no frame file', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/{ServiceName}/trace/{TraceId}/index.frame.json': frameWithTable('spans', [
          'TraceId',
        ]),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      await expect(store.resolveView('services/payments/trace')).rejects.toBeInstanceOf(
        FrameNotFoundError,
      );
    });
  });

  describe('settings inheritance', () => {
    const HOUR = { from: { value: -1, unit: 'hours' as const } };
    const DAY = { from: { value: -24, unit: 'hours' as const } };

    function frameWithSettings(
      settings: FrameDefinition['settings'],
      paramCols?: string[],
    ): FrameDefinition {
      return {
        ...(settings ? { settings } : {}),
        ...(paramCols ? { scope: { params: paramCols } } : {}),
        view: { tables: { requests: { table: {} } } },
      };
    }

    it('inherits a chain ancestor’s settings at a leaf that declares none', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/pack/index.frame.json': frameWithSettings({ default_timerange: DAY }),
        '@frames/pack/services/{ServiceName}/index.frame.json': frameWithSettings(undefined, [
          'ServiceName',
        ]),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      expect((await store.resolveView('pack/services/checkout')).page.settings).toEqual({
        default_timerange: DAY,
      });
    });

    it('lets the nearest declaration win over an ancestor’s', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/pack/index.frame.json': frameWithSettings({ default_timerange: DAY }),
        '@frames/pack/hosts/{HostName}/index.frame.json': frameWithSettings(
          { default_timerange: HOUR },
          ['HostName'],
        ),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      expect((await store.resolveView('pack/hosts/db1')).page.settings).toEqual({
        default_timerange: HOUR,
      });
      // The ancestor is unaffected by its descendant's override.
      expect((await store.resolveView('pack')).page.settings).toEqual({ default_timerange: DAY });
    });

    it('folds the same settings for a route whose required param is not bound yet', async () => {
      // Online validation reads the window it samples an unbound param over.
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/pack/index.frame.json': frameWithSettings({ default_timerange: DAY }),
        '@frames/pack/svc/index.frame.json': {
          scope: { params: ['ServiceName'] },
          view: { tables: {} },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      expect({
        settings: await store.resolveSettings('pack/svc'),
        plan: (await store.resolveRoutePlan('pack/svc')).settings,
      }).toEqual({
        settings: { default_timerange: DAY },
        plan: { default_timerange: DAY },
      });
    });

    it('resolves empty settings when nothing in the chain declares any', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/pack/index.frame.json': frameWithSettings(undefined),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      expect((await store.resolveView('pack')).page.settings).toEqual({});
    });

    it('applies a page’s own settings over its borrowed frame chain', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/pack/index.frame.json': frameWithSettings({ default_timerange: DAY }),
        '@frames/pack/audit.page.json': {
          title: 'Audit',
          settings: { default_timerange: HOUR },
          page: PAGE_CONTENT,
        },
        '@frames/pack/plain.page.json': { title: 'Plain', page: PAGE_CONTENT },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      expect((await store.resolveView('pack/audit')).page.settings).toEqual({
        default_timerange: HOUR,
      });
      // A page that declares none still inherits the chain's.
      expect((await store.resolveView('pack/plain')).page.settings).toEqual({
        default_timerange: DAY,
      });
    });

    it('carries the nearest frame’s settings onto a Markdown file', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/pack/index.frame.json': frameWithSettings({ default_timerange: DAY }),
        '@frames/pack/notes.md': '# Notes',
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const resolved = await store.resolveRenderable('pack/notes.md');
      expect(resolved.kind).toBe('file');
      // The file renders inside `@block/frame` over this context, which is what
      // binds a window to its `@block/*` cells.
      expect(resolved.kind === 'file' ? resolved.context?.page.settings : undefined).toEqual({
        default_timerange: DAY,
      });
    });
  });

  describe('pages', () => {
    function frameWithTable(table: string): FrameDefinition {
      return { view: { tables: { [table]: { table: {} } } } };
    }

    it('renders a page over the nearest ancestor frame view at the page id', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/index.frame.json': frameWithTable('services_table'),
        '@frames/services/foo.page.json': { title: 'Foo', page: PAGE_CONTENT },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const resolved = await store.resolveView('services/foo');
      // View comes from the frame; page + title from the page file.
      expect([...resolved.page.invocation.parameterized.relations.keys()]).toEqual([
        'services_table',
      ]);
      expect(resolved.page.route.frameId).toBe('services/foo');
      expect(resolved.title).toBe('Foo');
      expect(resolved.page.document.kind).toBe('page_definition');
      expect(pageOf(resolved.page.document)).toEqual(PAGE_CONTENT);
      // The borrowed frame is the page's ancestor breadcrumb.
      expect(resolved.breadcrumbs.map((b) => b.frameId)).toEqual(['services']);
    });

    it('reports per ancestor whether its own route renders a page', async () => {
      // An ancestor renders exactly when a page sits at its id.
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/paged/index.frame.json': frameWithTable('paged_table'),
        '@frames/paged/index.page.json': { title: 'Paged', page: PAGE_CONTENT },
        '@frames/paged/bare/index.frame.json': frameWithTable('bare_table'),
        '@frames/paged/bare/own/index.frame.json': frameWithTable('own_table'),
        '@frames/paged/bare/own/index.page.json': { title: 'Own', page: PAGE_CONTENT },
        '@frames/paged/bare/own/leaf.page.json': { title: 'Leaf', page: PAGE_CONTENT },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const resolved = await store.resolveView('paged/bare/own/leaf');
      expect(resolved.breadcrumbs.map((b) => [b.frameId, b.rendersPage])).toEqual([
        ['paged', true],
        ['paged/bare', false],
        ['paged/bare/own', true],
      ]);
    });

    it('labels each ancestor with the title its own route shows', async () => {
      // A crumb links to that ancestor's route, which renders its page — so the
      // page's title is the label. An ancestor with no page renders nothing and
      // has no title of its own, so the route names itself.
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/shop/index.frame.json': { view: { tables: {} } },
        '@frames/shop/index.page.json': { title: 'Shop overview', page: PAGE_CONTENT },
        '@frames/shop/bare/index.frame.json': { view: { tables: {} } },
        '@frames/shop/bare/leaf.page.json': { title: 'Leaf', page: PAGE_CONTENT },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const resolved = await store.resolveView('shop/bare/leaf');
      expect(resolved.breadcrumbs.map((b) => [b.frameId, b.title])).toEqual([
        ['shop', 'Shop overview'],
        ['shop/bare', 'bare'],
      ]);
    });

    it('falls back to the route segment when an ancestor page cannot be read', async () => {
      // A crumb's title is cosmetic, so a broken page beside an ancestor must
      // not fail the route being rendered.
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/shop/index.frame.json': { view: { tables: {} } },
        '@frames/shop/index.page.json': '{ not json',
        '@frames/shop/leaf.page.json': { title: 'Leaf', page: PAGE_CONTENT },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const resolved = await store.resolveView('shop/leaf');
      expect(resolved.breadcrumbs.map((b) => [b.frameId, b.title])).toEqual([['shop', 'shop']]);
    });

    it('serves a page co-located with a data-only frame, under its own title', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/index.frame.json': {
          view: { tables: { services_table: { table: {} } } },
        },
        '@frames/services/index.page.json': { title: 'Services overview', page: PAGE_CONTENT },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const resolved = await store.resolveView('services');
      expect([...resolved.page.invocation.parameterized.relations.keys()]).toEqual([
        'services_table',
      ]);
      expect(resolved.page.route.frameId).toBe('services');
      // The page names the route; the frame's title is for its own breadcrumb.
      expect(resolved.title).toBe('Services overview');
      expect(pageOf(resolved.page.document)).toEqual(PAGE_CONTENT);
      expect(resolved.breadcrumbs).toEqual([]);
    });

    it('binds an ancestor frame param for a page under a parameterized frame', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/{ServiceName}/index.frame.json': {
          scope: { params: ['ServiceName'] },
          view: { tables: { service_detail: { table: {} } } },
        },
        '@frames/services/{ServiceName}/logs.page.json': { title: 'Logs', page: PAGE_CONTENT },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const resolved = await store.resolveView('services/checkout/logs');
      expect(resolved.page.route.frameId).toBe('services/checkout/logs');
      expect(resolved.page.params).toEqual({ ServiceName: 'checkout' });
      expect(resolved.page.invocation.values.params).toEqual({
        ServiceName: 'checkout',
      });
      expect(pageOf(resolved.page.document)).toEqual(PAGE_CONTENT);
    });

    it('throws PageViewSourceError for a page with no frame to render against', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/orphan.page.json': { title: 'Page', page: PAGE_CONTENT },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      await expect(store.resolveView('orphan')).rejects.toBeInstanceOf(PageViewSourceError);
    });

    it('validateAll accepts a page over a data-only frame', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/index.frame.json': {
          view: { tables: { services_table: { table: {} } } },
        },
        '@frames/services/index.page.json': { title: 'Page', page: PAGE_CONTENT },
        '@frames/services/foo.page.json': { title: 'Foo', page: PAGE_CONTENT },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(result.ok).toBe(true);
    });

    it('validateAll flags a page with no frame in its chain', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/orphan.page.json': { title: 'Page', page: PAGE_CONTENT },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(errorsById(result)).toEqual({
        orphan: ['/ Page "orphan" has no frame in its route chain to render against'],
      });
    });

    it('validateAll flags a page that introduces a route param no frame owns', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/index.frame.json': frameWithTable('t'),
        '@frames/services/{Region}.page.json': { title: 'Page', page: PAGE_CONTENT },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(errorsById(result)).toEqual({
        'services/{Region}': [
          '/ "@frames/services/{Region}.page.json" uses a {Name} segment as a filename. Move it to "@frames/services/{Region}/index.page.json".',
          '/ Page "services/{Region}" introduces route segment {Region}, which no ancestor frame declares; pages cannot own params',
        ],
      });
    });

    it('validateAll flags a page defined twice via flat and index forms', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/index.frame.json': frameWithTable('t'),
        '@frames/services.page.json': { title: 'Page', page: PAGE_CONTENT },
        '@frames/services/index.page.json': { title: 'Page', page: PAGE_CONTENT },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(errorsById(result)).toEqual({
        services: [
          '/ Page "services" is defined twice (flat and index forms): @frames/services.page.json, @frames/services/index.page.json',
        ],
      });
    });

    it('validateAll schema-validates page files', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/services/index.frame.json': frameWithTable('t'),
        '@frames/services/index.page.json': { notAPage: true },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(errorsById(result)).toEqual({
        services: [
          '/ Instance does not have required property "page".',
          '/ Instance does not have required property "title".',
          '/ Unexpected property "notAPage"',
        ],
      });
    });
  });

  describe('resolveRenderedRoute', () => {
    function frame(): FrameDefinition {
      return { view: { tables: { t: { table: {} } } } };
    }

    /** Every routable shape at once, so one store answers the whole table. */
    async function storeWithRoutes(): Promise<FrameStore> {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/both/index.frame.json': frame(),
        '@frames/both/index.page.json': { title: 'Both', page: PAGE_CONTENT },
        '@frames/frameonly/index.frame.json': frame(),
        '@frames/pageonly/index.frame.json': frame(),
        '@frames/pageonly/leaf.page.json': { title: 'Leaf', page: PAGE_CONTENT },
        '@frames/param/{ServiceName}/index.frame.json': {
          ...frame(),
          scope: { params: ['ServiceName'] },
        },
        '@frames/withfile/index.frame.json': frame(),
        '@frames/withfile/readme.md': '# a note',
        '@frames/ns/leaf/index.frame.json': frame(),
      });
      return new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });
    }

    it('reports the document each kind of route renders', async () => {
      const store = await storeWithRoutes();
      const routes = [
        'both',
        'frameonly',
        'pageonly/leaf',
        'param/{ServiceName}',
        'param/checkout',
        'withfile/readme.md',
        'ns',
        'nothing',
      ];
      const resolved = await Promise.all(
        routes.map(async (id) => [id, await store.resolveRenderedRoute(id)] as const),
      );
      expect(Object.fromEntries(resolved)).toEqual({
        // A page at the id beats the frame there.
        both: {
          routeId: 'both',
          documentPath: '@frames/both/index.page.json',
          params: {},
          viewSourcePath: '@frames/both/index.frame.json',
        },
        frameonly: {
          routeId: 'frameonly',
          documentPath: '@frames/frameonly/index.frame.json',
          params: {},
          viewSourcePath: '@frames/frameonly/index.frame.json',
        },
        'pageonly/leaf': {
          routeId: 'pageonly/leaf',
          documentPath: '@frames/pageonly/leaf.page.json',
          params: {},
          // The page borrows the frame above it, so that is what compiles.
          viewSourcePath: '@frames/pageonly/index.frame.json',
        },
        // A route names the route, not an instance of it, so it binds
        // nothing — reporting `{ServiceName}` as a value would scope the view
        // to a service that cannot exist.
        'param/{ServiceName}': {
          routeId: 'param/{ServiceName}',
          documentPath: '@frames/param/{ServiceName}/index.frame.json',
          params: {},
          viewSourcePath: '@frames/param/{ServiceName}/index.frame.json',
        },
        // A concrete instance resolves the pattern and reports what it bound.
        'param/checkout': {
          routeId: 'param/{ServiceName}',
          documentPath: '@frames/param/{ServiceName}/index.frame.json',
          params: { ServiceName: 'checkout' },
          viewSourcePath: '@frames/param/{ServiceName}/index.frame.json',
        },
        // A file leaf renders through `resolveFile`, so it has no frame
        // document here — never the frame it renders within.
        'withfile/readme.md': null,
        // A namespace node, and an id nothing is routed at.
        ns: null,
        nothing: null,
      });
    });
  });

  describe('a workspace with virtual files', () => {
    const AD_HOC = JSON.stringify({ title: 'Ad hoc', page: PAGE_CONTENT });
    const VIEW_ONLY = {
      view: { tables: { logs: { table: {} } } },
    } satisfies FrameDefinition;

    /**
     * A view-only frame at `demo`, with `virtual` supplied by the caller. A
     * virtual file replaces the file at its path, as an injected `MemoryLayer`
     * does over the project directory in `noemata run`.
     */
    const storeWith = async (
      virtual: Record<string, string>,
      extra: Record<string, unknown> = {},
    ) =>
      await createMemoryFrameStore({
        '@frames/demo/index.frame.json': VIEW_ONLY,
        ...extra,
        ...virtual,
      });

    it('routes and renders a virtual page beside a view-only frame', async () => {
      const store = await storeWith({ '@frames/demo/index.page.json': AD_HOC });

      const resolved = await store.resolveView('demo');
      expect({
        renders: (await store.resolveRenderedRoute('demo'))?.documentPath,
        title: resolved.title,
        page: pageOf(resolved.page.document),
        // The frame it sits beside still supplies the view.
        tables: [...resolved.page.invocation.parameterized.relations.keys()],
      }).toEqual({
        renders: '@frames/demo/index.page.json',
        title: 'Ad hoc',
        page: PAGE_CONTENT,
        tables: ['logs'],
      });
    });

    it('validates a virtual page as the document it is', async () => {
      const store = await storeWith({
        '@frames/demo/index.page.json': JSON.stringify({
          title: 'Ad hoc',
          page: { '@block/nope': {} },
        }),
      });

      const result = await store.validateAll({
        only: new Set(['@frames/demo/index.page.json']),
      });
      expect(errorsById(result)).toEqual({
        demo: [
          expect.stringContaining(
            '/page/@block~1nope Instance does not match any of ["@block/accordion"',
          ),
        ],
      });
    });

    it('serves a routed markdown leaf from a virtual file', async () => {
      const store = await storeWith(
        { '@frames/demo/notes.md': '# from the caller' },
        { '@frames/demo/notes.md': '# on disk' },
      );

      const resolved = await store.resolveRenderable('demo/notes.md');
      expect(resolved.kind === 'file' ? resolved.text : null).toBe('# from the caller');
    });

    it('reads a base and its on-disk overlay alongside a virtual file', async () => {
      // The frame is a two-op bulk read while the virtual page is served by the
      // workspace, so this pins that the store's cursor bookkeeping still pairs
      // each result with its own base: the frame's `.overrides` overlay adds a
      // table, and the virtual page renders over the merged view.
      const store = await storeWith(
        { '@frames/demo/index.page.json': AD_HOC },
        {
          '@frames/demo/index.frame.overrides.json': { view: { tables: { extra: { table: {} } } } },
          '@frames/demo/index.page.overrides.json': { title: 'Ad hoc' },
        },
      );

      const resolved = await store.resolveView('demo');
      expect({
        title: resolved.title,
        tables: [...resolved.page.invocation.parameterized.relations.keys()].sort(),
      }).toEqual({
        title: 'Ad hoc',
        tables: ['extra', 'logs'],
      });
    });
  });

  describe('cross-file template files', () => {
    const VIEW_ONLY: FrameDefinition = { view: { tables: {} } };

    /**
     * The page carrying the `@block/use` under test, plus the frame it renders
     * over. A ref resolves against the file that authored it, which is this
     * page — sitting where its frame does.
     */
    function pageUsing(id: string, ref: string): Record<string, unknown> {
      return {
        [`@frames/${id}.frame.json`]: VIEW_ONLY,
        [`@frames/${id}.page.json`]: {
          title: 't',
          page: { '@block/fragment': { '@block/use': ref } },
        },
      };
    }

    it('loads templates from a .templates.json file referenced absolutely', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        ...pageUsing('main', 'shared/buttons.templates.json#primary'),
        '@frames/shared/buttons.templates.json': {
          templates: {
            blocks: { primary: { reference: { '@block/fragment': null } } },
          },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const registry = await store.getTemplateRegistry('main');
      expect(registry.get('@frames/shared/buttons.templates.json#/block/primary')).toBeDefined();
    });

    it('resolves relative refs against the frame file location', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        ...pageUsing('services/index', './buttons.templates.json#primary'),
        '@frames/services/buttons.templates.json': {
          templates: {
            blocks: { primary: { reference: { '@block/fragment': null } } },
          },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const registry = await store.getTemplateRegistry('services');
      // After normalization the ref is fully qualified.
      expect(registry.get('@frames/services/buttons.templates.json#/block/primary')).toBeDefined();
    });

    it('resolves `../` segments against the frame file location', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        ...pageUsing('services/auth/index', '../shared/x.templates.json#one'),
        '@frames/services/shared/x.templates.json': {
          templates: {
            blocks: { one: { reference: { '@block/fragment': null } } },
          },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const registry = await store.getTemplateRegistry('services/auth');
      expect(registry.get('@frames/services/shared/x.templates.json#/block/one')).toBeDefined();
    });

    it.each(['frame', 'page', 'workflows', 'resources', 'connectors'])(
      'rejects cross-file template references to a %s file before loading it',
      async (kind) => {
        const { workspace } = await makeWorkspaceFromPaths({
          ...pageUsing('main', `shared.${kind}.json#chart`),
          [`@frames/shared.${kind}.json`]: {
            templates: { blocks: { chart: { reference: { '@block/fragment': null } } } },
          },
        });
        const store = new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        });
        try {
          await expect(store.getTemplateRegistry('main')).rejects.toThrow(
            'are private to that file',
          );
        } finally {
          store.dispose();
        }
      },
    );

    it('skips refs whose target file is missing from the workspace', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        ...pageUsing('main', 'absent.templates.json#x'),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      // Registry construction shouldn't fail at request time; the
      // missing template surfaces when the runtime looks it up.
      const registry = await store.getTemplateRegistry('main');
      expect(() => registry.get('@frames/absent.templates.json#/block/x')).toThrow();
    });

    it('validateAll flags refs whose target file is missing', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        ...pageUsing('main', 'absent.templates.json#x'),
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(result.ok).toBe(false);
      expect(errorsById(result)).toEqual({
        main: [
          '/page/@block~1fragment References missing template file "@frames/absent.templates.json"',
        ],
      });
    });

    it('transitively loads templates files referenced from another templates file', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        ...pageUsing('main', 'shared/a.templates.json#one'),
        '@frames/shared/a.templates.json': {
          templates: {
            blocks: {
              one: {
                reference: { '@block/use': './b.templates.json#two' } as Block,
              },
            },
          },
        },
        '@frames/shared/b.templates.json': {
          templates: {
            blocks: { two: { reference: { '@block/fragment': null } } },
          },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const registry = await store.getTemplateRegistry('main');
      expect(registry.get('@frames/shared/a.templates.json#/block/one')).toBeDefined();
      expect(registry.get('@frames/shared/b.templates.json#/block/two')).toBeDefined();
    });

    it('resolves relative refs inside templates files against the templates file location', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        ...pageUsing('main', 'shared/a.templates.json#one'),
        '@frames/shared/a.templates.json': {
          templates: {
            // Relative ref resolves against `shared/`, not against main.
            blocks: {
              one: {
                reference: { '@block/use': './b.templates.json#two' } as Block,
              },
            },
          },
        },
        '@frames/shared/b.templates.json': {
          templates: {
            blocks: { two: { reference: { '@block/fragment': null } } },
          },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const registry = await store.getTemplateRegistry('main');
      expect(registry.get('@frames/shared/b.templates.json#/block/two')).toBeDefined();
    });

    it('resolveView aggregates usedTypes across the template closure and returns its sources', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        ...pageUsing('main', 'shared/widgets.templates.json#card'),
        '@frames/shared/widgets.templates.json': {
          templates: {
            blocks: {
              card: {
                reference: { '@block/table': { value: { '@expr/get': 'count' } } },
              },
            },
          },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const {
        page: { contextDocuments },
        usedTypes,
      } = await store.resolveView('main');

      // The root frame's page contributes @block/fragment + @block/use;
      // the referenced template file contributes @block/table + @expr/get.
      expect([...usedTypes.blocks].sort()).toEqual([
        '@block/fragment',
        '@block/table',
        '@block/use',
      ]);
      expect([...usedTypes.expressions].sort()).toEqual(['@expr/get']);
      expect(contextDocuments.map((source) => source.fileId)).toEqual([
        '@frames/shared/widgets.templates.json',
      ]);
    });

    it('validateAll schema-validates *.templates.json files', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        '@frames/good.templates.json': {
          templates: {
            blocks: { t: { reference: { '@block/fragment': null } } },
          },
        },
        '@frames/bad.templates.json': { not_templates: 'wrong shape' },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const result = await store.validateAll();
      expect(result.ok).toBe(false);
      expect(errorsById(result)).toEqual({
        '@frames/bad.templates.json': [
          '/ Instance does not have required property "templates".',
          '/ Unexpected property "not_templates"',
        ],
      });
    });

    it('validateAll records load errors for malformed templates files', async () => {
      const files = new Map<string, string>([['@frames/bad.templates.json', '{ not valid json']]);
      const store = await createMemoryFrameStore(Object.fromEntries(files));

      const result = await store.validateAll();
      expect(errorsById(result)).toEqual({
        '@frames/bad.templates.json': [
          '/ The file is not valid JSON (InvalidSymbol at line 1, column 3)',
        ],
      });
    });

    it('throws on lookup of a cross-file ref with an empty template name', async () => {
      const { workspace } = await makeWorkspaceFromPaths({
        ...pageUsing('main', 'shared.templates.json#'),
        '@frames/shared.templates.json': {
          templates: {
            blocks: { primary: { reference: { '@block/fragment': null } } },
          },
        },
      });
      const store = new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      });

      const registry = await store.getTemplateRegistry('main');
      // The ref normalizes to `@frames/shared.templates.json#/block/`,
      // which the registry has not registered. The lookup throws.
      expect(() => registry.get('@frames/shared.templates.json#/block/')).toThrow();
    });
  });
});

describe('FrameStore.resolveRenderable', () => {
  function frame(table: string, paramCols?: string[]): FrameDefinition {
    return {
      ...(paramCols
        ? { params: paramCols.map((column) => ({ type: 'string' as const, column })) }
        : {}),
      view: { tables: { [table]: { table: {} } } },
    };
  }

  it('resolves a frame path to a frame view', async () => {
    const { workspace } = await makeWorkspaceFromPaths({
      '@frames/services/index.frame.json': frame('requests'),
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    const resolved = await store.resolveRenderable('services');
    expect(resolved.kind).toBe('frame');
    expect(resolved).toMatchObject({ kind: 'frame', page: { route: { routeId: 'services' } } });
  });

  it('resolves a `.md` path to its document plus its nearest-frame context', async () => {
    const { workspace } = await makeWorkspaceFromPaths({
      '@frames/services/index.frame.json': frame('requests'),
      '@frames/services/notes.md': '# Service notes',
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    const resolved = await store.resolveRenderable('services/notes.md');
    expect(resolved.kind).toBe('file');
    if (resolved.kind !== 'file') {
      throw new Error('expected file');
    }
    expect(resolved).toMatchObject({
      matchedPath: 'services/notes.md',
      path: '@frames/services/notes.md',
      title: 'notes.md',
      text: '# Service notes',
    });
    expect(resolved.context?.matchedPath).toBe('services');
  });

  it('renders a top-level document with no surrounding frame (null context)', async () => {
    const { workspace } = await makeWorkspaceFromPaths({ '@frames/readme.md': 'hello' });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    const resolved = await store.resolveRenderable('readme.md');
    expect(resolved).toMatchObject({ kind: 'file', text: 'hello', context: null });
  });

  it('maps a parameterized route to the pattern file and binds the frame context', async () => {
    const { workspace } = await makeWorkspaceFromPaths({
      '@frames/services/{ServiceName}/index.frame.json': frame('service_detail', ['ServiceName']),
      '@frames/services/{ServiceName}/notes.md': 'param note',
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    const resolved = await store.resolveRenderable('services/checkout/notes.md');
    if (resolved.kind !== 'file') {
      throw new Error('expected file');
    }
    // The file lives in the literal `{ServiceName}` dir, not `checkout`.
    expect(resolved.path).toBe('@frames/services/{ServiceName}/notes.md');
    expect(resolved.text).toBe('param note');
    expect(resolved.context?.page.route.frameId).toBe('services/checkout');
  });

  it('reads a runtime expression input outside the frame scope as current contents', async () => {
    const fixture = await createFrameFixture({ '@data/sample.csv': 'a,b\n1,2\n' });
    const store = new FrameStore(fixture.directory.select(FRAME_STORE_SCOPE), {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });
    expect(await store.read('@data/sample.csv')).toEqual({ string: 'a,b\n1,2\n' });
    await expect(store.read('@data/absent.csv')).rejects.toBeInstanceOf(FileNotFoundError);
    store.dispose();
  });

  it('throws FileNotFoundError for a `.md` path with no file', async () => {
    const { workspace } = await makeWorkspaceFromPaths({});
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    await expect(store.resolveRenderable('missing.md')).rejects.toBeInstanceOf(FileNotFoundError);
  });

  it('bumps the document revision when the markdown file changes (HMR)', async () => {
    const { files, write } = await makeWorkspaceFromPaths({
      '@frames/services/index.frame.json': frame('requests'),
      '@frames/services/notes.md': '# v1',
    });
    const store = files.store();

    await store.resolveRenderable('services/notes.md');
    expect(store.getRouteRevision('services/notes.md')).toBe(0);

    await write('@frames/services/notes.md', '# v2');

    expect(store.getRouteRevision('services/notes.md')).toBe(1);
  });

  it('bumps the document revision when an ancestor frame changes (HMR)', async () => {
    const { files, write } = await makeWorkspaceFromPaths({
      '@frames/services/index.frame.json': frame('requests'),
      '@frames/services/notes.md': '# notes',
    });
    const store = files.store();

    await store.resolveRenderable('services/notes.md');
    await write('@frames/services/index.frame.json', JSON.stringify(frame('edited')));

    expect(store.getRouteRevision('services/notes.md')).toBe(1);
  });
});

describe('resolveHostRoute', () => {
  it('returns inherited route settings without changing the frame document', async () => {
    const child = makeDefinition({ tables: {} });
    const { workspace } = await makeWorkspaceFromPaths({
      '@frames/pack/index.frame.json': {
        ...makeDefinition({ tables: {} }),
        settings: { default_timerange: { from: '-2h' } },
      },
      '@frames/pack/child.frame.json': child,
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });
    const snapshot = await hostViewInstance(store, '@frames/pack/child.workflows.json');
    expect(snapshot?.route?.settings).toEqual({ default_timerange: { from: '-2h' } });
    expect(snapshot?.view.closure.get('pack/child')?.document.definition.settings).toBeUndefined();
    expect(child.settings).toBeUndefined();
  });

  it('runs on the frame hosting the file: its folder, an ancestor, or a matching sibling frame', async () => {
    const { workspace } = await makeWorkspaceFromPaths({
      '@frames/pack/index.frame.json': makeDefinition({ tables: { spans: { table: {} } } }),
      '@frames/pack/detectors.workflows.json': { workflows: {} },
      '@frames/pack/sub/deep.workflows.json': { workflows: {} },
      '@frames/pack/thing.frame.json': makeDefinition({ tables: {} }),
      '@frames/pack/thing.workflows.json': { workflows: {} },
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    const colocated = await hostViewInstance(store, '@frames/pack/detectors.workflows.json');
    expect(colocated?.route?.fileFrame.frameDocumentId).toBe('pack');
    // No frame in `pack/sub` — the walk reaches the ancestor.
    const ancestor = await hostViewInstance(store, '@frames/pack/sub/deep.workflows.json');
    expect(ancestor?.route?.fileFrame.frameDocumentId).toBe('pack');
    const sibling = await hostViewInstance(store, '@frames/pack/thing.workflows.json');
    expect(sibling?.route?.fileFrame.frameDocumentId).toBe('pack/thing');
  });

  it('returns the cached view node for the full view-reference closure', async () => {
    const base = makeDefinition({ tables: { logs: { table: {} } } });
    const { workspace } = await makeWorkspaceFromPaths({
      '@frames/lib/views/base.frame.json': base,
      '@frames/pack/index.frame.json': makeDefinition(viewWithFrameRefs(['lib/views/base'])),
      '@frames/pack/detectors.workflows.json': { workflows: {} },
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    const snapshot = await hostViewInstance(store, '@frames/pack/detectors.workflows.json');
    expect(snapshot?.route?.fileFrame.frameDocumentId).toBe('pack');
    expect(
      Object.fromEntries(
        [...(snapshot?.view.closure ?? [])].map(([id, { document }]) => [id, document.path]).sort(),
      ),
    ).toEqual({
      pack: '@frames/pack/index.frame.json',
      'lib/views/base': '@frames/lib/views/base.frame.json',
    });
    expect(snapshot?.view.closure.get('lib/views/base')?.document.definition).toEqual(base);
    const again = await hostViewInstance(store, '@frames/pack/detectors.workflows.json');
    expect(again?.view).toBe(snapshot?.view);
  });

  it('returns null when no frame exists at or above the file', async () => {
    const { workspace } = await makeWorkspaceFromPaths({
      '@frames/loose/detectors.workflows.json': { workflows: {} },
    });
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });
    const loose = await hostViewInstance(store, '@frames/loose/detectors.workflows.json');
    expect({ route: loose.route, relations: loose.parameterized.relations.size }).toEqual({
      route: null,
      relations: 0,
    });
  });
});

describe('resolveRouteDescent', () => {
  /** The host on one line and the section on the next, so a wrong descent reads as a diff. */
  function serializeDescent({ host, section }: RouteDescent): string[] {
    return [
      `${host.frameId} title=${host.title} view=${host.viewSourceId} page=${host.pagePath ?? '-'}`,
      ...(section
        ? [
            `${section.frameId} title=${section.title} key=${section.key} from=${section.fromPath ? 'path' : 'default'}`,
          ]
        : []),
    ];
  }

  const HUB = {
    '@frames/hub/index.frame.json': makeDefinition(viewWithFrameRefs([])),
    '@frames/hub/index.page.json': {
      title: 'Hub',
      routes: {
        default: 'overview',
        children: {
          overview: { title: 'Overview', block: PAGE_CONTENT },
          cpu: { title: 'CPU', block: PAGE_CONTENT },
        },
      },
      page: PAGE_CONTENT,
    },
  };

  it('renders the default child at the page’s own URL', async () => {
    const { workspace } = await makeWorkspaceFromPaths(HUB);
    expect(
      serializeDescent(
        await new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        }).resolveRouteDescent('hub'),
      ),
    ).toEqual([
      'hub title=Hub view=hub page=@frames/hub/index.page.json',
      'hub/overview title=Overview key=overview from=default',
    ]);
  });

  it('renders the section a path names, against the same view', async () => {
    const { workspace } = await makeWorkspaceFromPaths(HUB);
    expect(
      serializeDescent(
        await new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        }).resolveRouteDescent('hub/cpu'),
      ),
    ).toEqual([
      'hub title=Hub view=hub page=@frames/hub/index.page.json',
      'hub/cpu title=CPU key=cpu from=path',
    ]);
  });

  it('is one level for a page that declares no children', async () => {
    const { workspace } = await makeWorkspaceFromPaths({
      '@frames/hub/index.frame.json': makeDefinition(viewWithFrameRefs([])),
      '@frames/hub/index.page.json': { title: 'Hub', page: PAGE_CONTENT },
    });
    expect(
      serializeDescent(
        await new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        }).resolveRouteDescent('hub'),
      ),
    ).toEqual(['hub title=Hub view=hub page=@frames/hub/index.page.json']);
  });

  it('rejects a path naming a section the page does not declare', async () => {
    const { workspace } = await makeWorkspaceFromPaths(HUB);
    await expect(
      new FrameStore(workspace, {
        dialect: TEST_VIEW_DIALECT,
        credentials: null,
        planner: null,
      }).resolveRouteDescent('hub/nope'),
    ).rejects.toThrow(FrameNotFoundError);
  });

  it('renders the page alone when routes.default names no section', async () => {
    const { workspace } = await makeWorkspaceFromPaths({
      '@frames/hub/index.frame.json': makeDefinition(viewWithFrameRefs([])),
      '@frames/hub/index.page.json': {
        title: 'Hub',
        routes: {
          default: 'gone',
          children: { overview: { title: 'Overview', block: PAGE_CONTENT } },
        },
        page: PAGE_CONTENT,
      },
    });
    expect(
      serializeDescent(
        await new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        }).resolveRouteDescent('hub'),
      ),
    ).toEqual(['hub title=Hub view=hub page=@frames/hub/index.page.json']);
  });

  it('lets a file-defined route win a path a section also names', async () => {
    const { workspace } = await makeWorkspaceFromPaths({
      ...HUB,
      '@frames/hub/cpu/index.frame.json': makeDefinition(viewWithFrameRefs([])),
      '@frames/hub/cpu/index.page.json': { title: 'CPU route', page: PAGE_CONTENT },
    });
    expect(
      serializeDescent(
        await new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        }).resolveRouteDescent('hub/cpu'),
      ),
    ).toEqual(['hub/cpu title=CPU route view=hub/cpu page=@frames/hub/cpu/index.page.json']);
  });

  it('renders the page alone when its routes declare no children', async () => {
    // A page document parses without validating, so a hand-authored `routes`
    // block missing `children` reaches the descent.
    const { workspace } = await makeWorkspaceFromPaths({
      '@frames/hub/index.frame.json': makeDefinition(viewWithFrameRefs([])),
      '@frames/hub/index.page.json': {
        title: 'Hub',
        routes: { default: 'cpu' },
        page: PAGE_CONTENT,
      },
    });
    expect(
      serializeDescent(
        await new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        }).resolveRouteDescent('hub'),
      ),
    ).toEqual(['hub title=Hub view=hub page=@frames/hub/index.page.json']);
  });

  it('reports the page a section belongs to from the path-only matchers', async () => {
    // A section has no route file and no view of its own: it is part of its
    // page. So the matchers that answer "what renders here" report that page,
    // and the one that compiles a view refuses the section outright.
    const { workspace } = await makeWorkspaceFromPaths(HUB);
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    const match = store.matchRoutePath('hub/cpu');
    expect({ routeId: match?.matchedPath, section: match?.section }).toEqual({
      routeId: 'hub',
      section: 'cpu',
    });
    expect((await store.resolveRenderedRoute('hub/cpu'))?.documentPath).toBe(
      '@frames/hub/index.page.json',
    );
    await expect(store.resolveView('hub/cpu', {})).rejects.toThrow(FrameNotFoundError);
  });

  it('renders nothing at a path whose last segment the page does not declare', async () => {
    const { workspace } = await makeWorkspaceFromPaths(HUB);
    const store = new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    // `matchRoutePath` reads no page, so it reports the last segment as a candidate key.
    expect(store.matchRoutePath('hub/index')?.section).toBe('index');
    expect(await store.resolveRenderedRoute('hub/index')).toBeNull();
  });

  it('resolves a section path to its page view, with the section named', async () => {
    const { workspace } = await makeWorkspaceFromPaths(HUB);
    const resolved = await new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    }).resolveRenderable('hub/cpu');

    expect(
      resolved.kind === 'frame' && {
        frameId: resolved.page.route.frameId,
        title: resolved.title,
        section: resolved.section?.key,
      },
    ).toEqual({ frameId: 'hub', title: 'Hub', section: 'cpu' });
  });

  it('plans a section against the view source, params and settings of its page', async () => {
    // What `noemata run @claude_code/tools` needs before it renders: a section
    // binds the chain params its page does, against the same view, and reports
    // the window that chain resolves — all without a param being bound yet.
    const { workspace } = await makeWorkspaceFromPaths(HUB);
    const plan = await new FrameStore(workspace, {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    }).resolveRoutePlan('hub/cpu');

    expect(plan).toEqual({ viewSourceId: 'hub', params: [], settings: {} });
  });

  it('reports a section’s revision from the page that declares it', async () => {
    // A section is authored inside its page and has no revision of its own, so
    // an `@block/outlet` resolving one re-resolves when that page is edited.
    const { files, write } = await makeWorkspaceFromPaths(HUB);
    const store = files.store();
    // Resolving records the page's dependency set, which is what an edit moves.
    await store.resolvePage('hub/cpu');
    await write(
      '@frames/hub/index.page.json',
      JSON.stringify({ ...HUB['@frames/hub/index.page.json'], title: 'Hub v2' }),
    );

    // `revision$` replays the current revision on subscribe.
    const revision = await firstValueFrom(
      store.revision$('hub/cpu').pipe(filter((value) => value !== 0)),
    );
    expect(revision).toBe(store.getRouteRevision('hub'));
    expect(revision).toBeGreaterThan(0);
  });

  it('has no section for a frame-served route with no page', async () => {
    const { workspace } = await makeWorkspaceFromPaths({
      '@frames/bare/index.frame.json': makeDefinition(viewWithFrameRefs([])),
    });
    expect(
      serializeDescent(
        await new FrameStore(workspace, {
          dialect: TEST_VIEW_DIALECT,
          credentials: null,
          planner: null,
        }).resolveRouteDescent('bare'),
      ),
    ).toEqual(['bare title=bare view=bare page=-']);
  });
});
