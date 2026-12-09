import { afterEach, assert, expect, it } from 'vitest';
import type { TemplatesDefinition } from '@noemata/frames-schema/templates/templates_definition.ts';
import { templateSourceDocuments } from '../testing/template_source_documents.ts';
import { decodeStepValue } from '../workflows/runtime/step_value_codec.ts';
import { effectHarness } from './testing/effect_harness.ts';

const harnesses: ReturnType<typeof effectHarness>[] = [];
const file = '@frames/team/actions.templates.json';
function harness(expressions: TemplatesDefinition['expressions']) {
  const h = effectHarness(
    null,
    undefined,
    templateSourceDocuments([{ file_id: file, templates: { expressions } }]),
  );
  harnesses.push(h);
  return h;
}
afterEach(() => {
  for (const h of harnesses.splice(0)) {
    h.controller.abort();
  }
});

it('passes an unresolved secret handle through partial parameters without serializing it', async () => {
  const h = harness({
    action: {
      partial: {
        parameters: {
          type: 'object',
          properties: { credential: {} },
          required: ['credential'],
          additionalProperties: false,
        },
        template: { '@expr/get': 'credential.path' },
      },
    },
  });
  const result = await h.run([
    {
      '@expr/use': {
        ref: `${file}#action`,
        params: {
          credential: { '@expr/secret': '@frames/team/token.secret.json' },
        },
      },
    },
  ]);
  assert('completed' in result, JSON.stringify(result));
  expect(decodeStepValue(result.completed.outputs[0])).toBe('@frames/team/token.secret.json');
});

it('rejects checkpointing a secret handle', async () => {
  const h = harness({});
  const result = await h.run([{ '@expr/secret': '@frames/team/token.secret.json' }]);
  expect('failed' in result).toBe(true);
});

it('resolves secret references authored in a template relative to that template', async () => {
  const h = harness({
    configured: {
      reference: {
        '@expr/use': {
          ref: '#action',
          params: {
            credential: { '@expr/secret': './token.secret.json' },
          },
        },
      },
    },
    action: {
      partial: {
        parameters: { type: 'object', properties: { credential: {} } },
        template: { '@expr/get': 'credential.path' },
      },
    },
  });
  const result = await h.run([{ '@expr/use': `${file}#configured` }]);
  assert('completed' in result, JSON.stringify(result));
  expect(decodeStepValue(result.completed.outputs[0])).toBe('@frames/team/token.secret.json');
});
