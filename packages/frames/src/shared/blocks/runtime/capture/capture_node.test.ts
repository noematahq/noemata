import { describe, expect, test } from 'vitest';
import noop from 'lodash-es/noop.js';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { pageDocumentKind } from '../../../document/page_document_kind.ts';
import { createMockFrameRuntime } from '../../nodes/testing/create_mock_db_runtime.ts';
import { createTestEngine } from '../../nodes/testing/create_test_engine.ts';
import { useAsyncValue } from '../hooks/use_async_value.ts';
import { useBindableState } from '../hooks/use_bindable_state.ts';
import { useContext } from '../hooks/use_context.ts';
import { elementResult } from '../reducer.ts';
import { FRAME_RUNTIME_KEY } from '../db_runtime_context.ts';
import { FILTER_CONTEXT_KEY } from '../filter_context.ts';
import { TIMERANGE_CONTEXT_KEY } from '../timerange_context.ts';
import { MergedDocument } from '../../../document/merged_document.ts';
import { buildStandaloneBlock } from './build_standalone_block.ts';

async function setup(pageText: string, extraBlocks?: Parameters<typeof createTestEngine>[0]) {
  const pageDocument = MergedDocument.fromText(pageDocumentKind, pageText, {
    path: '@frames/test.page.json',
    cached: testInterning.cached,
  });
  const page = pageDocument.definition.page;
  const engine = await createTestEngine(
    extraBlocks,
    undefined,
    noop,
    createMockFrameRuntime({ document: pageDocument }),
  );
  engine.render(page);
  await engine.waitUntilSettled();
  return { engine, page };
}

describe('Engine.captureNode', () => {
  test('captures an external context binding as a crossing edge with its current value', async () => {
    const { engine } = await setup(`{
  "title": "Test",
  "page": {
    "@block/context": {
      "extend": { "greeting": { "@expr/state": "hello" } },
      "block": {
        "@block/panel": {
          "title": "Greeting",
          "@block/text": { "text": { "@expr/get_context": "greeting" } }
        }
      }
    }
  }
}`);

    const root = engine.buildSnapshot().root!;
    expect(root.type).toBe('@element/inspectable');

    const capture = engine.captureNode(root.id)!;
    expect(capture.fragment).toEqual({
      '@block/panel': {
        title: 'Greeting',
        '@block/text': { text: { '@expr/get_context': 'greeting' } },
      },
    });
    expect(capture.source?.path).toBe('@frames/test.page.json');
    // The binding carries both its declaring `@expr/state` (authoring
    // re-declares it) and its peeked value (notebook freezes it).
    expect(capture.reads).toEqual([
      {
        key: 'greeting',
        scope: 'external',
        kind: 'binding',
        expression: { '@expr/state': 'hello' },
        value: { available: true, current: 'hello' },
      },
    ]);
    expect(capture.frame).toBeUndefined();
    expect(capture.timerange).toBeUndefined();
    expect(capture.filters).toBeUndefined();

    // Authoring re-declares the writable state as-is.
    const authoring = buildStandaloneBlock(capture);
    expect(authoring.warnings).toEqual([]);
    expect(authoring.block).toEqual({
      '@block/context': {
        extend: { greeting: { '@expr/state': 'hello' } },
        ...(capture.fragment as Record<string, unknown>),
      },
    });

    // Notebook freezes the on-screen value into a writable seed.
    const notebook = buildStandaloneBlock(capture, { mode: 'notebook' });
    expect(notebook.warnings).toEqual([]);
    expect(notebook.block).toEqual({
      '@block/context': {
        extend: { greeting: 'hello' },
        ...(capture.fragment as Record<string, unknown>),
      },
    });

    engine.dispose();
  });

  test('a withBlock shorthand child captures at its own granularity', async () => {
    // The panel is authored as a `@block/panel` property inside the context's
    // props — no single-key wrapper exists in the JSON. The shorthand fragment
    // registration still resolves it as its own fragment, so the copy is the
    // panel (with `greeting` as a crossing edge), not the enclosing context.
    const { engine } = await setup(`{
  "title": "Test",
  "page": {
    "@block/context": {
      "extend": { "greeting": { "@expr/state": "hello" } },
      "@block/panel": {
        "title": "Greeting",
        "@block/text": { "text": { "@expr/get_context": "greeting" } }
      }
    }
  }
}`);

    const root = engine.buildSnapshot().root!;
    expect(root.type).toBe('@element/inspectable');

    const capture = engine.captureNode(root.id)!;
    expect(capture.fragment).toEqual({
      '@block/panel': {
        title: 'Greeting',
        '@block/text': { text: { '@expr/get_context': 'greeting' } },
      },
    });
    expect(capture.reads).toEqual([
      {
        key: 'greeting',
        scope: 'external',
        kind: 'binding',
        expression: { '@expr/state': 'hello' },
        value: { available: true, current: 'hello' },
      },
    ]);
    expect(buildStandaloneBlock(capture).block).toEqual({
      '@block/context': {
        extend: { greeting: { '@expr/state': 'hello' } },
        ...(capture.fragment as Record<string, unknown>),
      },
    });

    engine.dispose();
  });

  test('a fragment that declares its own bindings is self-contained', async () => {
    const { engine } = await setup(`{
  "title": "Test",
  "page": {
    "@block/context": {
      "id": "ctx",
      "extend": { "greeting": { "@expr/state": "hello" } },
      "@block/panel": {
        "title": "Greeting",
        "@block/text": { "text": { "@expr/get_context": "greeting" } }
      }
    }
  }
}`);

    const nodeId = engine.resolveNodeIdById('ctx')!;
    const capture = engine.captureNode(nodeId)!;

    // Internal reads carry no value: the builder never materializes them.
    expect(capture.reads).toEqual([{ key: 'greeting', scope: 'internal', kind: 'binding' }]);

    const standalone = buildStandaloneBlock(capture);
    expect(standalone.warnings).toEqual([]);
    // No crossing edges — the copy is the bare authored fragment.
    expect(standalone.block).toEqual(capture.fragment);

    engine.dispose();
  });

  test('a read made while compiling an extend expression surfaces as a crossing edge', async () => {
    // The extend compiles through `useCompiler`'s full-context override,
    // which must stay wrapped in the node's `RecordingContext` — otherwise
    // every crossing edge consumed via `extend` silently vanishes from
    // captures and copies stop being self-contained.
    const { engine } = await setup(`{
  "title": "Test",
  "page": {
    "@block/context": {
      "extend": { "outer": { "@expr/state": "up" } },
      "block": {
        "@block/context": {
          "id": "inner",
          "extend": { "x": { "@expr/get_context": "outer" } },
          "block": { "@block/text": { "text": { "@expr/get_context": "x" } } }
        }
      }
    }
  }
}`);

    const nodeId = engine.resolveNodeIdById('inner')!;
    const capture = engine.captureNode(nodeId)!;
    expect(capture.reads).toEqual([
      {
        key: 'outer',
        scope: 'external',
        kind: 'binding',
        expression: { '@expr/state': 'up' },
        value: { available: true, current: 'up' },
      },
      { key: 'x', scope: 'internal', kind: 'computed' },
    ]);

    engine.dispose();
  });

  test('a computed crossing edge carries its declaring expression and its dependencies', async () => {
    // `label` is declared above the fragment as a live handlebars derivation
    // over `base`. The copy must re-declare the expression as-is (staying
    // live) rather than freeze its value — and chase the expression's own
    // dependency (`base`, per-entry ledger) into the preamble so the carried
    // expression still resolves.
    const { engine } = await setup(`{
  "title": "Test",
  "page": {
    "@block/context": {
      "extend": {
        "base": { "@expr/state": "checkout" },
        "label": { "@expr/handlebars": "svc: {{base}}" }
      },
      "block": {
        "@block/panel": {
          "title": "Label",
          "@block/text": { "text": { "@expr/get_context": "label" } }
        }
      }
    }
  }
}`);

    const root = engine.buildSnapshot().root!;
    const capture = engine.captureNode(root.id)!;
    // `base` is a chased-only binding (peeked, cheap); `label` is a
    // directly-read computed edge (peeked for free since it is already live).
    // Both also carry their declaring expression for authoring.
    expect(capture.reads).toEqual([
      {
        key: 'base',
        scope: 'external',
        kind: 'binding',
        expression: { '@expr/state': 'checkout' },
        value: { available: true, current: 'checkout' },
      },
      {
        key: 'label',
        scope: 'external',
        kind: 'computed',
        expression: { '@expr/handlebars': 'svc: {{base}}' },
        value: { available: true, current: 'svc: checkout' },
      },
    ]);

    // Authoring re-declares both, staying live.
    const standalone = buildStandaloneBlock(capture);
    expect(standalone.warnings).toEqual([]);
    expect(standalone.block).toEqual({
      '@block/context': {
        extend: {
          base: { '@expr/state': 'checkout' },
          label: { '@expr/handlebars': 'svc: {{base}}' },
        },
        ...(capture.fragment as Record<string, unknown>),
      },
    });

    // Notebook freezes `label` to its literal value; `base` seeds writably.
    const notebook = buildStandaloneBlock(capture, { mode: 'notebook' });
    expect(notebook.warnings).toEqual([]);
    expect(notebook.block).toEqual({
      '@block/context': {
        extend: {
          base: 'checkout',
          label: { '@expr/literal': 'svc: checkout' },
        },
        ...(capture.fragment as Record<string, unknown>),
      },
    });

    engine.dispose();
  });

  test('a flat copy with sibling-dependent extend entries renders self-contained', async () => {
    // `derived` (captured as its declaring expression) reads its sibling
    // `base` (captured as a value seed). Both land flat in the copy's one
    // extend map — and must resolve there: the context declares its whole
    // key set before compiling entries, so even the eager `get_context`
    // read binds to the sibling's slot rather than the parent chain.
    const { engine } = await setup(
      `{
  "title": "Test",
  "page": {
    "@block/context": {
      "extend": {
        "base": { "@expr/state": "checkout" },
        "derived": { "@expr/get_context": "base" }
      },
      "block": { "@block/derived_probe": {} }
    }
  }
}`,
      {
        '@block/derived_probe': {
          reduce() {
            const value = useAsyncValue(useContext('derived'));
            return elementResult({ '@element/derived_probe': { value } });
          },
        },
      },
    );

    const root = engine.buildSnapshot().root!;
    const capture = engine.captureNode(root.id)!;
    const standalone = buildStandaloneBlock(capture);
    expect(standalone.warnings).toEqual([]);
    expect(standalone.block).toEqual({
      '@block/context': {
        extend: {
          base: { '@expr/state': 'checkout' },
          derived: { '@expr/get_context': 'base' },
        },
        '@block/derived_probe': {},
      },
    });

    // The generated copy is self-contained: rendered from scratch in a
    // fresh engine, the carried expression resolves its sibling seed.
    const copyEngine = await createTestEngine({
      '@block/derived_probe': {
        reduce() {
          const value = useAsyncValue(useContext('derived'));
          return elementResult({ '@element/derived_probe': { value } });
        },
      },
    });
    copyEngine.render(standalone.block);
    await copyEngine.waitUntilSettled();
    expect(copyEngine.buildSnapshot().root!.props).toEqual({ value: 'checkout' });
    copyEngine.dispose();

    engine.dispose();
  });

  test('surfaces the borrowed frame and re-establishes it on the copy', async () => {
    const { engine } = await setup(
      `{
  "title": "Test",
  "page": {
    "@block/panel": { "title": "Data", "@block/frame_probe": {} }
  }
}`,
      {
        '@block/frame_probe': {
          reduce() {
            useContext(FRAME_RUNTIME_KEY);
            return { children: null };
          },
        },
      },
    );

    const root = engine.buildSnapshot().root!;
    expect(root.type).toBe('@element/inspectable');

    const capture = engine.captureNode(root.id)!;
    // The root-seeded runtime sits above the captured panel — a crossing edge.
    expect(capture.frame).toEqual({ frameId: 'test' });
    expect(buildStandaloneBlock(capture).block).toEqual({
      '@block/context': {
        frame: { frame_id: 'test' },
        ...(capture.fragment as Record<string, unknown>),
      },
    });

    engine.dispose();
  });

  test('the ambient filter scope surfaces as filters and seeds the notebook copy', async () => {
    const { engine } = await setup(
      `{
  "title": "Test",
  "page": {
    "@block/context": {
      "filters": ["ServiceName = 'checkout'", { "field": { "column": "env", "value": "prod" } }],
      "block": {
        "@block/panel": { "title": "Filtered", "@block/filter_probe": {} }
      }
    }
  }
}`,
      {
        '@block/filter_probe': {
          reduce() {
            useContext(FILTER_CONTEXT_KEY);
            return { children: null };
          },
        },
      },
    );

    const root = engine.buildSnapshot().root!;
    expect(root.type).toBe('@element/inspectable');

    const capture = engine.captureNode(root.id)!;
    expect(capture.filters?.map((filter) => filter.label)).toEqual([
      "ServiceName = 'checkout'",
      'env = prod',
    ]);
    // Notebook copies carry the filters. Authoring copies use the paste
    // destination's filter scope.
    expect(buildStandaloneBlock(capture, { mode: 'notebook' })).toEqual({
      block: {
        '@block/context': {
          filters: [
            "ServiceName = 'checkout'",
            { field: { column: 'env', value: 'prod', operator: 'eq' } },
          ],
          ...(capture.fragment as Record<string, unknown>),
        },
      },
      warnings: [],
    });
    expect(buildStandaloneBlock(capture)).toEqual({ block: capture.fragment, warnings: [] });

    engine.dispose();
  });

  test('captures the ambient timerange read by a descendant', async () => {
    const { engine } = await setup(
      `{
  "title": "Test",
  "page": {
    "@block/context": {
      "timerange": { "from": "now-15m" },
      "block": {
        "@block/panel": { "title": "Window", "@block/tr_probe": {} }
      }
    }
  }
}`,
      {
        '@block/tr_probe': {
          reduce() {
            useContext(TIMERANGE_CONTEXT_KEY);
            return { children: null };
          },
        },
      },
    );

    const root = engine.buildSnapshot().root!;
    expect(root.type).toBe('@element/inspectable');

    const capture = engine.captureNode(root.id)!;
    expect(capture.timerange).toMatchObject({ from: 'now-15m', to: 'now' });
    expect(capture.reads).toEqual([]);

    // The `timerange` option seeds writably in `@block/context`, so a
    // timerange picker inside the copy keeps its setter.
    const live = buildStandaloneBlock(capture);
    expect(live.block).toEqual({
      '@block/context': {
        timerange: { from: 'now-15m' },
        ...(capture.fragment as Record<string, unknown>),
      },
    });

    const pinned = buildStandaloneBlock(capture, { mode: 'notebook' });
    const timerange = capture.timerange!;
    expect(pinned.block).toEqual({
      '@block/context': {
        timerange: {
          from: new Date(timerange.start).toISOString(),
          to: new Date(timerange.end).toISOString(),
        },
        ...(capture.fragment as Record<string, unknown>),
      },
    });

    engine.dispose();
  });

  test('a timerange established inside the fragment is not lifted', async () => {
    const { engine } = await setup(
      `{
  "title": "Test",
  "page": {
    "@block/context": {
      "id": "ctx",
      "timerange": { "from": "now-15m" },
      "@block/panel": { "title": "Window", "@block/tr_probe": {} }
    }
  }
}`,
      {
        '@block/tr_probe': {
          reduce() {
            useContext(TIMERANGE_CONTEXT_KEY);
            return { children: null };
          },
        },
      },
    );

    const nodeId = engine.resolveNodeIdById('ctx')!;
    const capture = engine.captureNode(nodeId)!;

    expect(capture.timerange).toBeUndefined();
    expect(buildStandaloneBlock(capture).block).toEqual(capture.fragment);

    engine.dispose();
  });

  test('carries private templates and inlines them into the standalone block', async () => {
    const { engine } = await setup(`{
  "title": "Test",
  "templates": {
    "blocks": {
      "badge": { "reference": { "@block/badge": { "title": "OK" } } }
    }
  },
  "page": {
    "@block/panel": { "title": "Status", "@block/use": "#/block/badge" }
  }
}`);

    const root = engine.buildSnapshot().root!;
    expect(root.type).toBe('@element/inspectable');

    const capture = engine.captureNode(root.id)!;
    // Materialization qualified the authored `#/block/badge` with its file,
    // in both the fragment ref and the carried template key.
    expect(capture.localTemplates).toEqual({
      '@frames/test.page.json#/block/badge': {
        reference: { '@block/badge': { title: 'OK' } },
      },
    });
    expect(capture.fragment).toEqual({
      '@block/panel': { title: 'Status', '@block/use': '@frames/test.page.json#/block/badge' },
    });

    // Notebook inlines the template body in place of the shorthand use property.
    const notebook = buildStandaloneBlock(capture, { mode: 'notebook' });
    expect(notebook.warnings).toEqual([]);
    expect(notebook.block).toEqual({
      '@block/panel': { title: 'Status', '@block/badge': { title: 'OK' } },
    });

    // Authoring carries private helpers into the destination page too.
    const authoring = buildStandaloneBlock(capture);
    expect(authoring.warnings).toEqual([]);
    expect(authoring.block).toEqual(notebook.block);

    engine.dispose();
  });

  test('a carried expression that uses a local template inlines it in agent mode', async () => {
    const { engine } = await setup(`{
  "title": "Test",
  "templates": {
    "expressions": {
      "label": { "reference": { "@expr/handlebars": "svc: {{base}}" } }
    }
  },
  "page": {
    "@block/context": {
      "extend": {
        "base": { "@expr/state": "checkout" },
        "label": { "@expr/use": "#/expr/label" }
      },
      "block": {
        "@block/panel": {
          "title": "Label",
          "@block/text": { "text": { "@expr/get_context": "label" } }
        }
      }
    }
  }
}`);

    const root = engine.buildSnapshot().root!;
    const capture = engine.captureNode(root.id)!;
    expect(capture.localTemplates).toEqual({
      '@frames/test.page.json#/expr/label': {
        reference: { '@expr/handlebars': 'svc: {{base}}' },
      },
    });

    const agent = buildStandaloneBlock(capture, { mode: 'agent' });
    expect(agent.warnings).toEqual([]);
    expect(agent.block).toEqual({
      '@block/context': {
        extend: {
          base: 'checkout',
          label: { '@expr/handlebars': 'svc: {{base}}' },
        },
        ...(capture.fragment as Record<string, unknown>),
      },
    });

    engine.dispose();
  });

  test('a SQL placeholder read is chased into the copy like any other dependency', async () => {
    // `rows` references `service` only through a `{service:String}` SQL
    // placeholder — never a `get_context`. The read happens while the query
    // compiles, so the per-entry ledger is what makes `service` visible; a
    // copy that carried only `rows` would paste a query with an unbound
    // placeholder.
    const { engine } = await setup(
      `{
  "title": "Test",
  "page": {
    "@block/context": {
      "extend": {
        "service": { "@expr/state": "checkout" },
        "rows": { "@expr/query": "SELECT count() FROM spans WHERE service = {service:String}" }
      },
      "block": {
        "@block/panel": { "title": "Rows", "@block/rows_probe": {} }
      }
    }
  }
}`,
      {
        '@block/rows_probe': {
          reduce() {
            useAsyncValue(useContext('rows'));
            return { children: null };
          },
        },
      },
    );

    const root = engine.buildSnapshot().root!;
    const capture = engine.captureNode(root.id)!;

    expect(capture.reads.map((read) => ({ key: read.key, kind: read.kind }))).toEqual([
      { key: 'rows', kind: 'computed' },
      { key: 'service', kind: 'binding' },
    ]);
    // Authoring re-declares both, so the pasted query still binds its
    // placeholder; the query also borrows the frame's view, so the copy
    // re-establishes that too.
    expect(buildStandaloneBlock(capture).block).toEqual({
      '@block/context': {
        frame: { frame_id: 'test' },
        extend: {
          rows: { '@expr/query': 'SELECT count() FROM spans WHERE service = {service:String}' },
          service: { '@expr/state': 'checkout' },
        },
        ...(capture.fragment as Record<string, unknown>),
      },
    });

    engine.dispose();
  });

  test('a timeseries query carries the window it ran under', async () => {
    // `@expr/timeseries_query` *requires* a window (it throws without one), so
    // a copy that dropped it would not just re-scope — it would fail to run.
    const { engine } = await setup(
      `{
  "title": "Test",
  "page": {
    "@block/context": {
      "timerange": { "from": "now-15m" },
      "block": {
        "@block/context": {
          "id": "frag",
          "extend": {
            "series": { "@expr/timeseries_query": "SELECT count() FROM spans" }
          },
          "@block/rows_probe": {}
        }
      }
    }
  }
}`,
      {
        '@block/rows_probe': {
          reduce() {
            useAsyncValue(useContext('series'));
            return { children: null };
          },
        },
      },
    );

    const capture = engine.captureNode(engine.resolveNodeIdById('frag')!)!;
    expect(capture.timerange).toMatchObject({ from: 'now-15m', to: 'now' });

    // Authoring keeps the window relative so the copy re-resolves on paste;
    // notebook pins it to the bounds that were on screen.
    const preamble = (block: unknown) =>
      (block as Record<string, Record<string, unknown>>)['@block/context'].timerange;
    expect(preamble(buildStandaloneBlock(capture).block)).toEqual({ from: 'now-15m' });
    expect(preamble(buildStandaloneBlock(capture, { mode: 'notebook' }).block)).toEqual({
      from: new Date(capture.timerange!.start).toISOString(),
      to: new Date(capture.timerange!.end).toISOString(),
    });

    engine.dispose();
  });

  test('an authored context fragment keeps its own window, in both modes', async () => {
    // The fragment *is* an authored `@block/context` that sets its own
    // window. The copy wraps it in a preamble for the crossing edge, and the
    // authored `timerange` stays authored source — notebook must not pin it,
    // which would rewrite the block the user actually wrote.
    const { engine } = await setup(`{
  "title": "Test",
  "page": {
    "@block/context": {
      "extend": { "greeting": { "@expr/state": "hello" } },
      "block": {
        "@block/context": {
          "id": "inner",
          "timerange": { "from": "now-15m" },
          "@block/panel": {
            "title": "Greeting",
            "@block/text": { "text": { "@expr/get_context": "greeting" } }
          }
        }
      }
    }
  }
}`);

    const capture = engine.captureNode(engine.resolveNodeIdById('inner')!)!;
    // The window is established inside the fragment, so it is not a crossing edge.
    expect(capture.timerange).toBeUndefined();

    const expected = (extend: unknown) => ({
      '@block/context': { extend, ...(capture.fragment as Record<string, unknown>) },
    });
    expect(buildStandaloneBlock(capture).block).toEqual(
      expected({ greeting: { '@expr/state': 'hello' } }),
    );
    expect(buildStandaloneBlock(capture, { mode: 'notebook' }).block).toEqual(
      expected({ greeting: 'hello' }),
    );
    // Both modes leave the authored relative window untouched.
    for (const mode of ['authoring', 'notebook'] as const) {
      const block = buildStandaloneBlock(capture, { mode }).block as Record<string, any>;
      expect(block['@block/context']['@block/context'].timerange).toEqual({ from: 'now-15m' });
    }

    engine.dispose();
  });

  test('a multi-hop dependency chain is chased to its root', async () => {
    // `label` → `prefixed` → `base`: only `label` is read by the fragment, so
    // every carried expression in between has to come along or the copy
    // resolves nothing.
    const { engine } = await setup(`{
  "title": "Test",
  "page": {
    "@block/context": {
      "extend": {
        "base": { "@expr/state": "checkout" },
        "prefixed": { "@expr/handlebars": "svc: {{base}}" },
        "label": { "@expr/handlebars": "[{{prefixed}}]" }
      },
      "block": {
        "@block/panel": {
          "title": "Label",
          "@block/text": { "text": { "@expr/get_context": "label" } }
        }
      }
    }
  }
}`);

    const root = engine.buildSnapshot().root!;
    const capture = engine.captureNode(root.id)!;
    expect(capture.reads.map((read) => read.key)).toEqual(['base', 'label', 'prefixed']);

    const standalone = buildStandaloneBlock(capture);
    expect(standalone.warnings).toEqual([]);

    // The copy resolves the whole chain from scratch in a fresh engine.
    const copyEngine = await createTestEngine();
    copyEngine.render(standalone.block);
    await copyEngine.waitUntilSettled();
    expect(JSON.stringify(copyEngine.buildSnapshot().root)).toContain('[svc: checkout]');
    copyEngine.dispose();

    engine.dispose();
  });

  test('a notebook copy seeds a binding writably, so a writer still works', async () => {
    // Notebook freezes values, but a *binding* must stay settable: a primitive
    // seed is the `extend` shorthand for `@expr/state`, so an `@block/option`
    // (or any writer) in the copy keeps its setter.
    // Read *and* write through the same seam `@block/option` uses, so this
    // asserts the contract a writer actually depends on.
    const probe = {
      '@block/writable_probe': {
        reduce() {
          const [value, setSelected] = useBindableState<string>(
            { '@expr/context_state': 'selected' },
            '',
          );
          return elementResult({ '@element/writable_probe': { value, setSelected } });
        },
      },
    };
    const { engine } = await setup(
      `{
  "title": "Test",
  "page": {
    "@block/context": {
      "extend": { "selected": { "@expr/state": "Tokens" } },
      "block": { "@block/writable_probe": {} }
    }
  }
}`,
      probe,
    );

    const root = engine.buildSnapshot().root!;
    expect(root.props).toMatchObject({ value: 'Tokens' });

    const capture = engine.captureNode(root.id)!;
    const notebook = buildStandaloneBlock(capture, { mode: 'notebook' });
    expect(notebook.block).toEqual({
      '@block/context': { extend: { selected: 'Tokens' }, '@block/writable_probe': {} },
    });

    const copyEngine = await createTestEngine(probe);
    copyEngine.render(notebook.block);
    await copyEngine.waitUntilSettled();
    const copied = copyEngine.buildSnapshot().root!;
    expect(copied.props).toMatchObject({ value: 'Tokens' });

    // The frozen primitive seed is still a writable `@expr/state` slot: the
    // setter lands, where a read-only `@expr/literal` would swallow it.
    (copied.props!.setSelected as (next: string) => void)('Cost');
    await copyEngine.waitUntilSettled();
    expect(copyEngine.buildSnapshot().root!.props).toMatchObject({ value: 'Cost' });
    copyEngine.dispose();

    engine.dispose();
  });

  test('returns null for an unknown node', async () => {
    const { engine } = await setup(`{
  "title": "Test",
  "page": { "@block/text": "hello" }
}`);
    expect(engine.captureNode('$/does-not-exist')).toBeNull();
    engine.dispose();
  });
});
