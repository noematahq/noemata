import { describe, expect, test } from 'vitest';
import noop from 'lodash-es/noop.js';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { frameDocumentKind } from '../../document/frame_document_kind.ts';
import { MergedDocument } from '../../document/merged_document.ts';
import { templatesDocumentKind } from '../../templates/templates_document_kind.ts';
import { contextDocument } from '../../templates/template_registry.ts';
import { createTestEngine } from '../nodes/testing/create_test_engine.ts';
import { createMockFrameRuntime } from '../nodes/testing/create_mock_db_runtime.ts';
import type { Engine } from './engine.ts';
import type { SnapshotNode } from './snapshot.ts';

/**
 * Render `page` (an authored fragment from `frameDocument`) and return the
 * settled snapshot root — the inspect boundary the panel wraps itself in.
 */
async function renderPage(engine: Engine, page: AbstractBlock): Promise<SnapshotNode> {
  engine.render(page);
  await engine.waitUntilSettled();
  return engine.buildSnapshot().root!;
}

describe('inspect source resolution', () => {
  test('an inline panel resolves to its frame document and line', async () => {
    const frameDocument = MergedDocument.fromText(
      frameDocumentKind,
      `{
  "page": {
    "@block/panel": { "title": "Inline", "@block/text": "body" }
  }
}`,
      { path: '@frames/test.frame.json', cached: testInterning.cached },
    );
    const page = (frameDocument.definition as unknown as { page: AbstractBlock }).page;

    const engine = await createTestEngine(
      undefined,
      undefined,
      noop,
      createMockFrameRuntime({ document: frameDocument }),
    );
    const root = await renderPage(engine, page);

    expect(root.type).toBe('@element/inspectable');
    const expectedLine = frameDocument.getLocation(frameDocument.getPointer(page)!)?.line;
    const source = engine.getNodeSourceLocation(root.id)!;
    expect(source).toMatchObject({
      path: '@frames/test.frame.json',
      line: expectedLine,
      language: 'json',
    });
    expect(source.snippet).toBeTruthy();

    engine.dispose();
  });

  test('a panel reached through a props-reconstructing delegator resolves to the authored block', async () => {
    // Mirrors `@block/column` → `@block/stack`: the delegator rebuilds its child's
    // props into a fresh object with no source pointer, so resolution must walk
    // to the authored ancestor rather than the reconstructed node.
    const frameDocument = MergedDocument.fromText(
      frameDocumentKind,
      `{
  "page": {
    "@block/deleg": { "title": "Delegated", "@block/text": "body" }
  }
}`,
      { path: '@frames/test.frame.json', cached: testInterning.cached },
    );
    const page = (frameDocument.definition as unknown as { page: AbstractBlock }).page;

    const engine = await createTestEngine(
      {
        '@block/deleg': {
          reduce(props: object) {
            return { children: { '@block/panel': { ...props } } };
          },
        },
      },
      undefined,
      noop,
      createMockFrameRuntime({ document: frameDocument }),
    );
    const root = await renderPage(engine, page);

    expect(root.type).toBe('@element/inspectable');
    const expectedLine = frameDocument.getLocation(frameDocument.getPointer(page)!)?.line;
    const source = engine.getNodeSourceLocation(root.id)!;
    expect(source).toMatchObject({
      path: '@frames/test.frame.json',
      line: expectedLine,
      language: 'json',
    });
    expect(source.snippet).toBeTruthy();

    engine.dispose();
  });

  test('a panel pulled in via @block/use resolves to its template file', async () => {
    const frameDocument = MergedDocument.fromText(
      frameDocumentKind,
      `{
  "page": {
    "@block/use": { "ref": "@frames/shared.templates.json#/block/card" }
  }
}`,
      { path: '@frames/test.frame.json', cached: testInterning.cached },
    );
    const templatesDocument = MergedDocument.fromText(
      templatesDocumentKind,
      `{
  "templates": {
    "blocks": {
      "card": { "reference": { "@block/panel": { "title": "Shared", "@block/text": "body" } } }
    }
  }
}`,
      { path: '@frames/shared.templates.json', cached: testInterning.cached },
    );
    const page = (frameDocument.definition as unknown as { page: AbstractBlock }).page;
    const cardPanel = (
      templatesDocument.definition.templates as unknown as {
        blocks: { card: { reference: object } };
      }
    ).blocks.card.reference;
    const expectedLine = templatesDocument.getLocation(
      templatesDocument.getPointer(cardPanel)!,
    )?.line;

    const engine = await createTestEngine(
      undefined,
      undefined,
      noop,
      createMockFrameRuntime({
        document: frameDocument,
        contextDocuments: [
          contextDocument(
            '@frames/shared.templates.json',
            templatesDocument.definition.templates,
            templatesDocument,
          ),
        ],
      }),
    );
    const root = await renderPage(engine, page);

    expect(root.type).toBe('@element/inspectable');
    const source = engine.getNodeSourceLocation(root.id)!;
    expect(source).toMatchObject({
      path: '@frames/shared.templates.json',
      line: expectedLine,
      language: 'json',
    });
    expect(source.snippet).toBeTruthy();

    engine.dispose();
  });
});
