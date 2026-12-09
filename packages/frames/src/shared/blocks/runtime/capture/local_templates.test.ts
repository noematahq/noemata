import { expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { TemplatesDefinition } from '@noemata/frames-schema/templates/templates_definition.ts';
import { contextDocument, createTemplateRegistry } from '../../../templates/template_registry.ts';
import { MergedDocument } from '../../../document/merged_document.ts';
import { templatesDocumentKind } from '../../../templates/templates_document_kind.ts';
import { collectLocalTemplates } from './local_templates.ts';

const FILE = '@frames/test.page.json';
const SHARED = '@frames/shared.templates.json';

test('collects private helpers transitively through regular, lazy, and Markdown uses', () => {
  const registry = createTemplateRegistry({
    path: FILE,
    definition: {
      templates: {
        blocks: {
          card: { reference: { '@block/use': '#badge' } },
          badge: { reference: { '@block/text': 'OK' } },
          unused: { reference: { '@block/text': 'unused' } },
        },
      },
    },
  });
  const templates = collectLocalTemplates(
    { '@block/md': '```block\n{"@block/use_lazy":"#card"}\n```' },
    registry,
  );
  expect(templates).toEqual({
    [`${FILE}#/block/card`]: { reference: { '@block/use': '#badge' } },
    [`${FILE}#/block/badge`]: { reference: { '@block/text': 'OK' } },
  });
});

test('bounds cycles and excludes literal data, malformed cells, and shared libraries', () => {
  const recursive = { reference: { '@block/use': '#recursive' } };
  const shared: TemplatesDefinition = {
    blocks: { card: { reference: { '@block/text': 'Shared card' } } },
  };
  const library = MergedDocument.fromText(
    templatesDocumentKind,
    JSON.stringify({ templates: shared }),
    {
      path: SHARED,
      cached: testInterning.cached,
    },
  );
  const registry = createTemplateRegistry(
    {
      path: FILE,
      definition: {
        templates: {
          blocks: { recursive, unused: { reference: { '@block/text': 'unused' } } },
        },
      },
    },
    [contextDocument(SHARED, library.definition.templates, library)],
  );
  expect(
    collectLocalTemplates(
      [
        { '@block/use': '#recursive' },
        { '@expr/literal': { '@block/use': '#unused' } },
        { '@block/md': '```block\n{"@block/use":"#unused"\n```' },
        { '@block/use': `${SHARED}#card` },
      ],
      registry,
    ),
  ).toEqual({ [`${FILE}#/block/recursive`]: recursive });
});
