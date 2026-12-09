import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { pageDocumentKind } from '../document/page_document_kind.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { documentFromDefinition } from '../testing/document_from_definition.ts';
import { templatesDocumentKind } from './templates_document_kind.ts';
import { createTemplateRegistry, contextDocument } from './template_registry.ts';

describe('createTemplateRegistry', () => {
  test('returns local block and expression templates synchronously', () => {
    const block = { reference: { '@block/fragment': null } } as const;
    const expression = {
      partial: {
        parameters: { type: 'object', properties: {} },
        template: { '@expr/literal': 'hello' },
      },
    } as const;
    const page = documentFromDefinition(
      pageDocumentKind,
      {
        title: 'Test',
        page: { '@block/fragment': null },
        templates: { blocks: { card: block }, expressions: { label: expression } },
      },
      { path: '@frames/home.page.json' },
    );

    const registry = createTemplateRegistry(page);

    expect(registry.get('#/block/card')).toEqual(block);
    expect(registry.get('@frames/home.page.json#/expr/label')).toEqual(expression);
  });

  test('returns templates from another file synchronously', () => {
    const page = documentFromDefinition(
      pageDocumentKind,
      { title: 'Test', page: { '@block/fragment': null } },
      { path: '@frames/home.page.json' },
    );
    const block = {
      partial: {
        parameters: { type: 'object', properties: {} },
        template: { '@block/fragment': null },
      },
    } as const;
    const expression = { reference: { '@expr/literal': 42 } } as const;
    const source = MergedDocument.fromText(
      templatesDocumentKind,
      JSON.stringify({
        templates: { blocks: { card: block }, expressions: { answer: expression } },
      }),
      { path: '@frames/shared.templates.json', cached: testInterning.cached },
    );

    const registry = createTemplateRegistry(page, [
      contextDocument(source.path, source.definition.templates, source),
    ]);

    expect(registry.get('@frames/shared.templates.json#/block/card')).toEqual(block);
    expect(registry.get('@frames/shared.templates.json#/expr/answer')).toEqual(expression);
  });
});

describe('TemplateRegistry.extend', () => {
  test('returns a new registry and leaves the extended registry and its file scopes unchanged', () => {
    const page = documentFromDefinition(
      pageDocumentKind,
      {
        title: 'Test',
        page: { '@block/fragment': null },
        templates: { blocks: { card: { reference: { '@block/fragment': null } } } },
      },
      { path: '@frames/home.page.json' },
    );
    const source = MergedDocument.fromText(
      templatesDocumentKind,
      JSON.stringify({ templates: { blocks: { badge: { reference: { '@block/text': 'OK' } } } } }),
      { path: '@frames/shared.templates.json', cached: testInterning.cached },
    );
    // Renders of one page share this registry (`PageInstanceNode.templates`).
    const shared = createTemplateRegistry(page);
    const scope = shared.forFile('@frames/other.page.json');
    const typesBefore = shared.types();

    const added = contextDocument(source.path, source.definition.templates, source);
    const extended = shared.extend([added]);

    const badge = '@frames/shared.templates.json#/block/badge';
    expect({
      extended: {
        same: extended === shared,
        badge: extended.has(badge),
        card: extended.has('#/block/card'),
      },
      shared: {
        badge: shared.has(badge),
        types: shared.types(),
        addedDocuments: shared.addedDocuments,
      },
      scope: { same: shared.forFile('@frames/other.page.json') === scope, badge: scope.has(badge) },
      addedDocuments: extended.addedDocuments.map((document) => document === added),
    }).toEqual({
      extended: { same: false, badge: true, card: true },
      shared: { badge: false, types: typesBefore, addedDocuments: [] },
      scope: { same: true, badge: false },
      addedDocuments: [true],
    });
  });
});
