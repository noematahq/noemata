import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import noop from 'lodash-es/noop.js';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { frameDocumentKind } from '../../../document/frame_document_kind.ts';
import { createMockFrameRuntime } from '../../nodes/testing/create_mock_db_runtime.ts';
import { createTestEngine } from '../../nodes/testing/create_test_engine.ts';
import { useBindableState } from '../hooks/use_bindable_state.ts';
import { elementResult } from '../reducer.ts';
import { MergedDocument } from '../../../document/merged_document.ts';
import { buildStandaloneBlock } from './build_standalone_block.ts';

// @vitest-environment jsdom

/** Reads *and* writes `selected` the way `@block/option` does. */
const PROBE = {
  '@block/option_probe': {
    reduce() {
      const [value, setSelected] = useBindableState<string>(
        { '@expr/context_state': 'selected' },
        '',
      );
      return elementResult({ '@element/option_probe': { value, setSelected } });
    },
  },
};

function setUrl(search: string): void {
  window.history.replaceState(null, '', search ? `/?${search}` : '/');
}

beforeEach(() => setUrl(''));
afterEach(() => setUrl(''));

async function setup(frameText: string) {
  const frameDocument = MergedDocument.fromText(frameDocumentKind, frameText, {
    path: '@frames/test.frame.json',
    cached: testInterning.cached,
  });
  const page = (frameDocument.definition as unknown as { page: AbstractBlock }).page;
  const engine = await createTestEngine(
    PROBE,
    undefined,
    noop,
    createMockFrameRuntime({ document: frameDocument }),
  );
  engine.render(page);
  await engine.waitUntilSettled();
  return { engine };
}

/**
 * A URL-synced binding read through `@expr/context_state` — the shape every
 * shipped control uses (`@block/option`, tabs, breakdown pickers). Both the
 * reader and the declaration differ from the plain `@expr/state` path, so the
 * copy has to recover the `@expr/url_state` declaration, not just a value.
 */
const FRAME = `{
  "page": {
    "@block/context": {
      "extend": {
        "selected": {
          "@expr/url_state": { "key": "metric", "schema": { "type": "string" }, "defaults": "Tokens" }
        }
      },
      "block": { "@block/option_probe": {} }
    }
  }
}`;

describe('Engine.captureNode with URL-synced state', () => {
  test('an @expr/context_state read of a url_state binding is a writable crossing edge', async () => {
    setUrl('metric=Cost');
    const { engine } = await setup(FRAME);

    const root = engine.buildSnapshot().root!;
    expect(root.props).toMatchObject({ value: 'Cost' });

    const capture = engine.captureNode(root.id)!;
    // Reading through `@expr/context_state` (not `@expr/get_context`) still
    // registers the read, and the URL value — not the default — is peeked.
    expect(capture.reads).toEqual([
      {
        key: 'selected',
        scope: 'external',
        kind: 'binding',
        expression: {
          '@expr/url_state': {
            key: 'metric',
            schema: { type: 'string' },
            defaults: 'Tokens',
          },
        },
        value: { available: true, current: 'Cost' },
      },
    ]);

    engine.dispose();
  });

  test('authoring re-declares the url_state binding, keeping the copy URL-synced', async () => {
    setUrl('metric=Cost');
    const { engine } = await setup(FRAME);
    const capture = engine.captureNode(engine.buildSnapshot().root!.id)!;

    const authoring = buildStandaloneBlock(capture);
    expect(authoring.warnings).toEqual([]);
    expect(authoring.block).toEqual({
      '@block/context': {
        extend: {
          selected: {
            '@expr/url_state': {
              key: 'metric',
              schema: { type: 'string' },
              defaults: 'Tokens',
            },
          },
        },
        '@block/option_probe': {},
      },
    });

    // Pasted elsewhere it still tracks the same query param: the copy picks up
    // the URL value rather than the declaration's default.
    const copyEngine = await createTestEngine(PROBE);
    copyEngine.render(authoring.block);
    await copyEngine.waitUntilSettled();
    expect(copyEngine.buildSnapshot().root!.props).toMatchObject({ value: 'Cost' });
    copyEngine.dispose();

    engine.dispose();
  });

  test('notebook freezes the url_state binding off the URL but keeps it writable', async () => {
    setUrl('metric=Cost');
    const { engine } = await setup(FRAME);
    const capture = engine.captureNode(engine.buildSnapshot().root!.id)!;

    const notebook = buildStandaloneBlock(capture, { mode: 'notebook' });
    expect(notebook.warnings).toEqual([]);
    // The on-screen value seeds as a bare primitive — the `extend` shorthand
    // for a writable `@expr/state` — so the copy no longer reads or writes the
    // URL, but a control inside it still has its setter.
    expect(notebook.block).toEqual({
      '@block/context': { extend: { selected: 'Cost' }, '@block/option_probe': {} },
    });

    // Render the copy against a *different* URL: it keeps the frozen value.
    setUrl('metric=Sessions');
    const copyEngine = await createTestEngine(PROBE);
    copyEngine.render(notebook.block);
    await copyEngine.waitUntilSettled();
    const copied = copyEngine.buildSnapshot().root!;
    expect(copied.props).toMatchObject({ value: 'Cost' });

    (copied.props!.setSelected as (next: string) => void)('Latency');
    await copyEngine.waitUntilSettled();
    expect(copyEngine.buildSnapshot().root!.props).toMatchObject({ value: 'Latency' });
    // Writing the frozen slot must not leak back into the URL.
    expect(new URLSearchParams(window.location.search).get('metric')).toBe('Sessions');
    copyEngine.dispose();

    engine.dispose();
  });
});
