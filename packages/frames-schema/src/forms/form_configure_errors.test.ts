import { expect, it } from 'vitest';
import { formConfigureErrors } from './form_configure_errors.ts';

const parameters = {
  type: 'object' as const,
  properties: {
    service: { type: 'string' as const },
    threshold: { type: 'number' as const, default: 2 },
    level: { type: 'string' as const },
  },
  required: ['service', 'threshold', 'level'],
};

it('reports unknown, duplicate, and missing required fields', () => {
  expect(
    formConfigureErrors(
      {
        wizard: {
          steps: [
            {
              title: 'A',
              fields: [
                { key: 'params.service', text: {} },
                { key: 'params.other', text: {} },
              ],
            },
            { title: 'B', fields: [{ key: 'params.service', text: {} }] },
          ],
        },
      },
      parameters,
    ),
  ).toEqual([
    'Form field "params.other" does not name a template parameter.',
    'Form field "params.service" is declared twice.',
    'Required template parameter "level" has no form field "params.level".',
  ]);
});

it('accepts a form that covers every required parameter without a default, and local fields', () => {
  expect(
    formConfigureErrors(
      {
        form: {
          fields: [
            { key: 'params.service', text: {} },
            { key: 'params.level', text: {} },
            { key: 'mode', select: { options: [{ value: 'simple' }] } },
          ],
        },
      },
      parameters,
    ),
  ).toEqual([]);
});
