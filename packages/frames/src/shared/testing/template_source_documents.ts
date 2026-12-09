import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { contextDocument, type ContextDocument } from '../templates/template_registry.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';

/**
 * Builds context documents for template sources in tests.
 */
export function templateSourceDocuments(
  sources: WorkflowDefinition['template_sources'] = [],
): ContextDocument[] {
  return sources.map(({ file_id, templates }) => {
    const document = MergedDocument.fromText(templatesDocumentKind, JSON.stringify({ templates }), {
      path: file_id,
      cached: testInterning.cached,
    });
    return contextDocument(file_id, document.definition.templates, document);
  });
}
