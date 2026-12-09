import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import noop from 'lodash-es/noop.js';
import { tableFromArrays } from '@uwdata/flechette';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { initBrowserTelemetry } from '@noemata/telemetry/browser';
import { Table } from '@noemata/table/table.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { frameDocumentKind } from '../../document/frame_document_kind.ts';
import { pageDocumentKind } from '../../document/page_document_kind.ts';
import { pageOf } from '../../document/route_document.ts';
import { FrameViews } from '../../testing/frame_views.ts';
import { UNSCOPED } from '../../view/model/view_scope.ts';
import { createBlockRegistry } from '../registry/create_block_registry.ts';
import { createExpressionRegistry } from '../registry/create_expression_registry.ts';
import { createPreloadedEngine } from '../nodes/testing/create_preloaded_engine.ts';
import { createMockFrameRuntime } from '../nodes/testing/create_mock_db_runtime.ts';
import { createSeededEngine } from '../nodes/testing/seed_root_frame_runtime.ts';
import { TEST_VIEW_DIALECT } from '../../testing/test_view_dialect.ts';
import { MergedDocument } from '../../document/merged_document.ts';
import { useMemo } from './hooks/use_memo.ts';
import { useState } from './hooks/use_state.ts';
import { useKeyedScopes } from './hooks/use_keyed_scopes.ts';
import { TIMERANGE_CONTEXT_KEY } from './timerange_context.ts';

describe('zone pause/resume nesting', () => {
  test('useMemo before in-render setState does not schedule a second render', async () => {
    // Why: nested Hooks.cycle calls share a single zone. If pause/resume
    // weren't depth-counted, the inner cycle's resume would unpause the
    // parent's zone mid-render, causing the synchronous setV(1) below to
    // fire invalidate and schedule an extra cycle.
    let renderCount = 0;

    const engine = await createPreloadedEngine({
      '@block/leak-probe': () => {
        renderCount++;
        useMemo(() => 42, []);
        const [v, setV] = useState(0);
        if (v === 0) {
          setV(1);
        }
        return { '@element/leak-probe': { v } };
      },
    });

    engine.render({ '@block/leak-probe': {} });
    await engine.waitUntilSettled();

    expect(renderCount).toBe(1);

    engine.dispose();
  });

  test('claude_code.frame.json does not enter a runaway render loop (with zone.js)', async () => {
    // zone.js is loaded by initBrowserTelemetry and patches Promise. Match
    // the browser's microtask semantics so loop conditions are reproducible.
    initBrowserTelemetry({ enabled: true }, { runId: null, untracedURLs: [] });
    const integrationsDir = resolve(__dirname, '../../../../../../packages/integrations');
    const packDir = resolve(integrationsDir, 'claude_code/frames');
    const text = readFileSync(resolve(packDir, 'index.frame.json'), 'utf-8');
    const document = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    // The page renders over that frame's view; the pack keeps the two apart.
    const pageDocument = MergedDocument.fromText(
      pageDocumentKind,
      readFileSync(resolve(packDir, 'index.page.json'), 'utf-8'),
      { path: '@frames/test.page.json', cached: testInterning.cached },
    );
    // The claude_code view layers on the pack's base views, the
    // @opentelemetry views, and the core detection views, which read other
    // packs' views — resolve every pack from the integrations tree.
    const integrationDir = (pack: string) =>
      pack === '@core' ? 'core/@core' : `${pack.slice(1)}/frames`;
    const compiled = await new FrameViews(async (name) => {
      const [, pack, rest] = name.match(/^(@[^/]+)\/(.+)$/) ?? [];
      const dir = pack ? integrationDir(pack) : undefined;
      if (!dir || !rest) {
        throw new Error(`unexpected frame reference in this test: ${name}`);
      }
      const nestedPath = resolve(integrationsDir, dir, `${rest}.frame.json`);
      return MergedDocument.fromText(frameDocumentKind, readFileSync(nestedPath, 'utf-8'), {
        path: `@frames/${name}.frame.json`,
        cached: testInterning.cached,
      });
    }, TEST_VIEW_DIALECT).view(document);
    // engine.query must return a real Table (not the mock default `[]`)
    // so consumers like @block/table don't error before the loop manifests.
    const runtime = createMockFrameRuntime({
      document,
      view: compiled.parameterize(UNSCOPED),
      engine: { query: async () => Table.fromArrow(tableFromArrays({})) },
    });

    // Do not preload — the loop only manifests when async registry loads
    // interleave with reducer cycles, which createTestEngine hides.
    const blockRegistry = createBlockRegistry();
    const expressionRegistry = createExpressionRegistry();

    // The page renders directly (not via `@block/frame`); seed the runtime
    // on the root so its queries resolve.
    const engine = createSeededEngine(
      runtime,
      { reducer: blockRegistry, compiler: expressionRegistry },
      { onError: () => {} },
    );

    // Loose ceiling distinguishing "settled" from "runaway"; a runaway
    // would sail past 200 in ~100ms, settled lands well below.
    const MAX_RENDERS = 100;
    let renderCount = 0;
    let exceeded = false;
    const sub = engine.renderComplete$.subscribe(() => {
      renderCount++;
      if (renderCount >= MAX_RENDERS && !exceeded) {
        exceeded = true;
        sub.unsubscribe();
        engine.dispose();
      }
    });

    const page = pageOf(pageDocument) as AbstractBlock;
    const wrapped: AbstractBlock = {
      '@block/context': {
        extend: {
          [TIMERANGE_CONTEXT_KEY]: {
            '@expr/state': {
              defaults: {
                '@expr/timerange': { from: { value: -15, unit: 'minutes' } },
              },
            },
          },
        },
        block: page,
      },
    } as AbstractBlock;

    engine.render(wrapped);

    await new Promise<void>((r) => setTimeout(r, 300));

    expect(exceeded).toBe(false);
    expect(renderCount).toBeLessThan(MAX_RENDERS);

    if (!exceeded) {
      sub.unsubscribe();
      engine.dispose();
    }
  });

  test('per-render scope.run + in-render setState stays bounded', async () => {
    // Hooks like useExpressionValue / useBindableState enter a child
    // Hooks.cycle on every render via scope.run. With a non-counting
    // pause flag, the child cycle's resume would unpause the parent and
    // each render's setState would schedule another render — runaway.
    // The MAX_RENDERS guard caps the loop so the test fails fast.
    const MAX_RENDERS = 50;
    let renderCount = 0;
    let exceeded = false;

    const engine = await createPreloadedEngine(
      {
        '@block/loop-probe': () => {
          renderCount++;
          if (renderCount > MAX_RENDERS) {
            exceeded = true;
            return null;
          }
          const scope = useKeyedScopes(['per-cycle']);
          scope.run('per-cycle', () => 42);
          const [, setTick] = useState(0);
          setTick((prev) => prev + 1);
          return { '@element/loop-probe': { renderCount } };
        },
      },
      noop,
    );

    engine.render({ '@block/loop-probe': {} });

    await new Promise<void>((r) => setTimeout(r, 100));

    expect(exceeded).toBe(false);
    expect(renderCount).toBeLessThanOrEqual(MAX_RENDERS);

    engine.dispose();
  });
});
