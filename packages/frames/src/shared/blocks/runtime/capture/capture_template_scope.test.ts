import { expect, test, onTestFinished } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { pageDocumentKind } from '../../../document/page_document_kind.ts';
import { frameDocumentKind } from '../../../document/frame_document_kind.ts';
import { applyOverlay, pageOverlay } from '../../../override/apply_overlay.ts';
import { createMemoryFrameStore } from '../../../testing/frame_fixture.ts';
import { createMockFrameRuntime } from '../../nodes/testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../nodes/testing/create_test_engine.ts';
import { frameRuntimeResolver } from '../../nodes/testing/frame_runtime_resolver.ts';
import { MergedDocument } from '../../../document/merged_document.ts';
import { documentFromDefinition } from '../../../testing/document_from_definition.ts';
import { buildStandaloneBlock } from './build_standalone_block.ts';

test.each(['authoring', 'notebook', 'agent'] as const)(
  '%s copies retain private helpers under borrowed frames and overlays',
  async (mode) => {
    const frame = documentFromDefinition(
      frameDocumentKind,
      { view: { tables: {} } },
      { path: '@frames/data.frame.json' },
    );
    const resolver = frameRuntimeResolver(createMockFrameRuntime({ document: frame }));
    for (const borrow of [false, true]) {
      for (const markdown of [false, true]) {
        const child: Block = markdown
          ? { '@block/md': '```block\n{"@block/use_lazy":"#badge"}\n```' }
          : { '@block/use': '#badge' };
        const panel: Block = { '@block/panel': { id: 'captured', title: 'Status', block: child } };
        const base = documentFromDefinition(
          pageDocumentKind,
          {
            title: 'Source',
            page: borrow ? { '@block/context': { frame: 'data', block: panel } } : panel,
            templates: {
              blocks: {
                badge: { reference: { '@block/text': { text: { '@expr/use': '#label' } } } },
              },
              expressions: { label: { reference: { '@expr/literal': 'base' } } },
            },
          },
          { path: '@frames/source.page.json' },
        );
        const document = applyOverlay(
          pageOverlay,
          base,
          JSON.stringify({
            templates: {
              expressions: { label: { reference: { '@expr/literal': 'private label' } } },
            },
          }),
          '@frames/source.page.overrides.json',
        );
        const engine = await createTestEngine(
          undefined,
          undefined,
          undefined,
          createMockFrameRuntime({ document }),
          resolver,
        );
        onTestFinished(() => {
          engine.dispose();
        });
        const rendered = await renderAndSettle(engine, document.definition.page);
        expect(rendered.errorCount).toBe(0);
        const capture = engine.captureNode(engine.resolveNodeIdById('captured')!)!;
        expect(Object.keys(capture.localTemplates).sort()).toEqual([
          '@frames/source.page.json#/block/badge',
          '@frames/source.page.json#/expr/label',
        ]);
        const copy = buildStandaloneBlock(capture, { mode });
        expect(copy.warnings).toEqual([]);
        const text = JSON.stringify({ title: 'Destination', page: copy.block });
        const store = await createMemoryFrameStore({
          '@frames/destination.frame.json': { view: { tables: {} } },
          '@frames/destination.page.json': text,
        });
        onTestFinished(() => store.dispose());
        expect((await store.validateAll()).diagnostics.errors).toEqual([]);
        const target = MergedDocument.fromText(pageDocumentKind, text, {
          path: '@frames/destination.page.json',
          cached: testInterning.cached,
        });
        const replay = await createTestEngine(
          undefined,
          undefined,
          undefined,
          createMockFrameRuntime({ document: target }),
          resolver,
        );
        onTestFinished(() => {
          replay.dispose();
        });
        const snapshot = await renderAndSettle(replay, target.definition.page);
        expect({
          errors: snapshot.errorCount,
          text: JSON.stringify(snapshot).includes('private label'),
        }).toEqual({ errors: 0, text: true });
      }
    }
  },
);
