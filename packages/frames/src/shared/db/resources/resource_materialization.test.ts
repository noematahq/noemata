import { expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { resourcesOverlay } from '../../override/apply_overlay.ts';
import { MergedDocument } from '../../document/merged_document.ts';
import { resourcesDocumentKind } from './resources_document_kind.ts';

it.each([
  (text: string, options: { path: string }) =>
    MergedDocument.fromText(resourcesDocumentKind, text, {
      ...options,
      cached: testInterning.cached,
    }),
  (text: string, options: { path: string }) =>
    resourcesOverlay.override.fromText(text, {
      ...options,
      basePath: options.path,
      cached: testInterning.cached,
    }),
])('normalizes resource uses without interpreting payload fields', (fromText) => {
  const use = {
    ref: './resource.templates.json#source',
    params: {
      data: { use: './data.templates.json#value', then: './data.templates.json#notify' },
    },
  };
  const document = fromText(JSON.stringify({ resources: { test: { use } } }), {
    path: '@frames/team/resources.json',
  });
  expect({ definition: document.definition, refs: [...document.refs.templateFiles] }).toEqual({
    definition: {
      resources: {
        test: { use: { ...use, ref: '@frames/team/resource.templates.json#source' } },
      },
    },
    refs: ['@frames/team/resource.templates.json'],
  });
});
