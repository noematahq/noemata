import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { TemplatesDefinition } from '@noemata/frames-schema/templates/templates_definition.ts';
import type { NormalizedWorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { pageDocumentKind } from '../document/page_document_kind.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';
import { contextDocument } from '../templates/template_registry.ts';
import { documentFromDefinition } from '../testing/document_from_definition.ts';
import { computeWorkflowHash } from './workflow_hash.ts';
import { workflowTemplateDependencies } from './workflow_template_dependencies.ts';

const ROOT = '@frames/owner.frame.json';
const LIBRARY = '@frames/library.templates.json';
const VALUES = '@frames/values.templates.json';
const execute: NormalizedWorkflowExecute = { steps: [{ '@expr/use': `${LIBRARY}#outer` }] };

function runtime(value: number, unused: number) {
  const source = (fileId: string, templates: TemplatesDefinition) => {
    const document = MergedDocument.fromText(templatesDocumentKind, JSON.stringify({ templates }), {
      path: fileId,
      cached: testInterning.cached,
    });
    return contextDocument(fileId, document.definition.templates, document);
  };
  return {
    document: MergedDocument.fromText(pageDocumentKind, JSON.stringify({ view: { tables: {} } }), {
      path: ROOT,
      cached: testInterning.cached,
    }),
    contextDocuments: [
      source(LIBRARY, {
        expressions: {
          outer: { reference: { '@expr/use': `${VALUES}#inner` } },
          unused: { reference: { '@expr/literal': unused } },
        },
      }),
      source(VALUES, {
        expressions: {
          inner: { reference: { '@expr/literal': value } },
        },
      }),
    ],
  };
}

const hash = (value: number, unused: number) =>
  computeWorkflowHash({
    execute,
    schedule: false,
    templates: workflowTemplateDependencies(execute, runtime(value, unused)),
  });

describe('workflow template dependencies', () => {
  it('fingerprints transitive helper edits without including unused definitions', () => {
    expect(workflowTemplateDependencies(execute, runtime(1, 9))).toEqual({
      [`${LIBRARY}#/expr/outer`]: { reference: { '@expr/use': `${VALUES}#inner` } },
      [`${VALUES}#/expr/inner`]: { reference: { '@expr/literal': 1 } },
    });
    expect(hash(1, 9)).not.toBe(hash(2, 9));
    expect(hash(1, 9)).toBe(hash(1, 10));
  });

  it('keeps the hash stable when source enumeration order changes', () => {
    const original = runtime(1, 9);
    const reversed = { ...original, contextDocuments: [...original.contextDocuments].reverse() };
    expect(
      computeWorkflowHash({
        execute,
        schedule: false,
        templates: workflowTemplateDependencies(execute, reversed),
      }),
    ).toBe(hash(1, 9));
  });

  it('collects local partials and cycles once while ignoring literal payloads', () => {
    const document = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        title: 'Test',
        page: { '@block/fragment': null },
        templates: {
          expressions: {
            value: {
              partial: {
                parameters: { type: 'object', properties: { count: { type: 'number' } } },
                template: { '@expr/use': '#value' },
              },
            },
          },
          blocks: { label: { reference: { '@block/text': 'label' } } },
        },
      }),
      { path: ROOT, cached: testInterning.cached },
    );
    const body: NormalizedWorkflowExecute = {
      steps: [
        {
          '@expr/context': {
            extend: { payload: { '@expr/literal': { '@block/use': '#label' } } },
            expression: { '@expr/use': '#value' },
          },
        },
      ],
    };
    expect(
      Object.keys(workflowTemplateDependencies(body, { document, contextDocuments: [] })).sort(),
    ).toEqual([`${ROOT}#/expr/value`]);
  });

  it('preserves the hash for executions with no helper dependencies', () => {
    const body: NormalizedWorkflowExecute = { steps: [{ '@expr/literal': 1 }] };
    expect(computeWorkflowHash({ execute: body, schedule: false, templates: {} })).toBe(
      computeWorkflowHash({ execute: body, schedule: false }),
    );
  });
});

it('follows operator reference chains in the expression namespace', () => {
  const document = documentFromDefinition(
    pageDocumentKind,
    {
      title: 'Test',
      page: { '@block/fragment': null },
      templates: {
        expressions: {
          parse: { reference: { '@expr/use': '#inner' } },
          inner: { reference: { '@expr/json_parse': {} } },
        },
      },
    },
    { path: ROOT },
  );
  const body: NormalizedWorkflowExecute = {
    steps: [{ '@expr/literal': '{}' }, { '@expr/use': '#parse' }],
  };
  expect(
    Object.keys(workflowTemplateDependencies(body, { document, contextDocuments: [] })).sort(),
  ).toEqual([`${ROOT}#/expr/inner`, `${ROOT}#/expr/parse`]);
});

it('fingerprints expression references inside data fields named steps', () => {
  const body: NormalizedWorkflowExecute = {
    steps: [
      { '@expr/resolve': { steps: [{ '@expr/literal': 0 }, { '@expr/use': `${VALUES}#inner` }] } },
    ],
  };
  const fingerprint = (value: number) =>
    computeWorkflowHash({
      execute: body,
      schedule: false,
      templates: workflowTemplateDependencies(body, runtime(value, 9)),
    });
  expect(Object.keys(workflowTemplateDependencies(body, runtime(1, 9)))).toEqual([
    `${VALUES}#/expr/inner`,
  ]);
  expect(fingerprint(1)).not.toBe(fingerprint(2));
});

it('excludes detector connection parameters and helper definitions from the evaluation fingerprint', () => {
  const plain: NormalizedWorkflowExecute = { detect: { extract: { from: 'events' } } };
  const attached: NormalizedWorkflowExecute = {
    detect: {
      extract: {
        from: 'events',
        then: {
          notify: {
            '@expr/pipeline': {
              steps: [
                {
                  '@expr/use': {
                    ref: `${LIBRARY}#outer`,
                    params: { message: { '@expr/use': `${VALUES}#inner` } },
                  },
                },
              ],
            },
          },
        },
      },
    },
  };
  const sources = runtime(1, 9);
  const dependencies = workflowTemplateDependencies(attached, sources);
  expect(dependencies).toEqual({});
  expect(computeWorkflowHash({ execute: attached, schedule: false, templates: dependencies })).toBe(
    computeWorkflowHash({ execute: plain, schedule: false }),
  );
});
