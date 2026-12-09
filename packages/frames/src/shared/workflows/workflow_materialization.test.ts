import { afterEach, expect, it, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { frameDocumentKind } from '../document/frame_document_kind.ts';
import { indexDocumentValue } from '../document/fragment_analysis.ts';
import { visitTemplateUses } from '../templates/walk_use_refs.ts';
import { templatesOverlay, workflowsOverlay } from '../override/apply_overlay.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';
import { workflowsDocumentKind } from './workflows_document_kind.ts';
import type { DetectionKind } from './detection/detection_runtime_settings.ts';

const documents: { dispose(): void }[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const document of documents.splice(0)) {
    document.dispose();
  }
});

const detectors = [
  'extract',
  'threshold',
  'appears',
  'disappears',
  'value_change',
  'changes',
  'burn_rate',
] satisfies DetectionKind[];
const definition = {
  use: './workflow.templates.json#source',
  then: './actions.templates.json#notify',
  execute: Object.fromEntries(
    detectors.map((kind) => [
      kind,
      { then: { 'ops/~': { ref: './actions.templates.json#notify' } } },
    ]),
  ),
};
const templates = {
  workflows: {
    direct: { reference: { execute: definition.execute } },
    partial: {
      partial: {
        parameters: {
          type: 'object',
          properties: { value: { default: { then: './data.templates.json#unchanged' } } },
        },
        template: { execute: { detect: definition.execute } },
      },
    },
  },
};

it.each([
  [
    'workflow',
    (text: string, options: { path: string }) =>
      MergedDocument.fromText(workflowsDocumentKind, text, {
        ...options,
        cached: testInterning.cached,
      }),
    { workflows: { test: definition } },
    '/workflows/test',
  ],
  [
    'workflow override',
    (text: string, options: { path: string }) =>
      workflowsOverlay.override.fromText(text, {
        ...options,
        basePath: options.path,
        cached: testInterning.cached,
      }),
    { workflows: { test: definition } },
    '/workflows/test',
  ],
  [
    'workflow templates',
    (text: string, options: { path: string }) =>
      MergedDocument.fromText(workflowsDocumentKind, text, {
        ...options,
        cached: testInterning.cached,
      }),
    { templates },
    '/templates/workflows/direct/reference',
  ],
  [
    'workflow template overrides',
    (text: string, options: { path: string }) =>
      workflowsOverlay.override.fromText(text, {
        ...options,
        basePath: options.path,
        cached: testInterning.cached,
      }),
    { templates },
    '/templates/workflows/direct/reference',
  ],
  [
    'templates',
    (text: string, options: { path: string }) =>
      MergedDocument.fromText(templatesDocumentKind, text, {
        ...options,
        cached: testInterning.cached,
      }),
    { templates },
    '/templates/workflows/direct/reference',
  ],
  [
    'templates override',
    (text: string, options: { path: string }) =>
      templatesOverlay.override.fromText(text, {
        ...options,
        basePath: options.path,
        cached: testInterning.cached,
      }),
    { templates },
    '/templates/workflows/direct/reference',
  ],
] as const)('normalizes structural workflow roles in %s', (_name, fromText, input, root) => {
  const document = fromText(JSON.stringify(input), { path: '@frames/team/config.json' });
  if (!(document instanceof MergedDocument)) {
    documents.push(document);
  }
  const pointer = `${root}/execute/threshold/then/ops~1~0`;
  const fragment = document.getFragment(pointer);
  expect({
    fragment,
    pointer: fragment && document.getPointer(fragment),
    snippet: (document instanceof MergedDocument ? document.sources[0] : document)
      .getSnippet(pointer, 0)
      ?.lines[0].text.includes('./actions.templates.json#notify'),
    refs: [...document.refs.templateFiles].sort(),
  }).toEqual({
    fragment: { '@expr/use': { ref: '@frames/team/actions.templates.json#notify' } },
    pointer,
    snippet: true,
    refs:
      root === '/workflows/test'
        ? ['@frames/team/actions.templates.json', '@frames/team/workflow.templates.json']
        : ['@frames/team/actions.templates.json'],
  });
  const entries = vi.spyOn(Object, 'entries');
  const uses: string[] = [];
  visitTemplateUses(document.definition, (ref) => uses.push(ref));
  indexDocumentValue(document.definition);
  expect(entries).not.toHaveBeenCalled();
  expect(uses.every((ref) => ref === '@frames/team/actions.templates.json#notify')).toBe(true);
  expect(uses.length).toBe(
    ('workflows' in input ? detectors.length + 1 : 0) +
      ('templates' in input ? detectors.length * 2 : 0),
  );
});

it('leaves lookalike data untouched, including template defaults, literals, and arrays', () => {
  const data = {
    workflows: {
      test: {
        use: './data.templates.json#source',
        then: './data.templates.json#notify',
        execute: { threshold: { then: './data.templates.json#notify' } },
      },
    },
  };
  const input = {
    workflows: {
      test: { execute: { steps: [{ '@expr/literal': data }] }, then: { '@expr/literal': data } },
    },
    templates: {
      workflows: {
        test: {
          partial: {
            parameters: { type: 'object', properties: { payload: { default: data } } },
            template: { execute: { steps: [{ '@expr/literal': data }] } },
          },
        },
      },
    },
    unrelated: data,
  };
  const document = MergedDocument.fromText(frameDocumentKind, JSON.stringify(input), {
    path: '@frames/test.frame.json',
    cached: testInterning.cached,
  });
  const invalid = MergedDocument.fromText(
    workflowsDocumentKind,
    JSON.stringify({ workflows: [data.workflows.test] }),
    {
      path: '@frames/invalid.workflows.json',
      cached: testInterning.cached,
    },
  );
  expect({
    definition: document.definition,
    invalid: invalid.definition,
    refs: [...document.refs.templateFiles],
  }).toEqual({ definition: input, invalid: { workflows: [data.workflows.test] }, refs: [] });
});

it('indexes direct expressions and shorthand children of named branches', () => {
  const document = MergedDocument.fromText(
    workflowsDocumentKind,
    JSON.stringify({
      workflows: {
        test: {
          then: {
            shorthand: {
              ref: './actions.templates.json#notify',
              params: { credential: { '@expr/secret': './token.secret.json' } },
            },
            expression: { '@expr/use': './direct.templates.json#notify' },
          },
        },
      },
    }),
    { path: '@frames/team/check.workflows.json', cached: testInterning.cached },
  );
  expect(
    [...indexDocumentValue(document.definition).occurrences()].map(({ pointer, key, input }) => ({
      pointer,
      key,
      input,
    })),
  ).toEqual([
    {
      pointer: '/workflows/test/then/shorthand',
      key: '@expr/use',
      input: {
        ref: '@frames/team/actions.templates.json#notify',
        params: { credential: { '@expr/secret': '@frames/team/token.secret.json' } },
      },
    },
    {
      pointer: '/workflows/test/then/shorthand/@expr~1use/params/credential',
      key: '@expr/secret',
      input: '@frames/team/token.secret.json',
    },
    {
      pointer: '/workflows/test/then/expression',
      key: '@expr/use',
      input: '@frames/team/direct.templates.json#notify',
    },
  ]);
  const credential = document.getFragment('/workflows/test/then/shorthand/params/credential');
  expect(credential && document.getPointer(credential)).toBe(
    '/workflows/test/then/shorthand/params/credential',
  );
});
