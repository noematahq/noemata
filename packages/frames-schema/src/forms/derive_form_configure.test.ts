import { expect, it } from 'vitest';
import { DURATION_PATTERN } from '@noemata/std/duration.ts';
import { deriveFormConfigure } from './derive_form_configure.ts';

it('derives one field per parameter from the schema vocabulary', () => {
  expect(
    deriveFormConfigure({
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Entry name' },
        owner: { type: 'string', pattern: '^[a-z]+$' },
        level: { type: 'string', enum: ['warning', 'critical'], default: 'warning' },
        token: { type: 'string', format: 'secret' },
        from: { type: 'string', format: 'date-time' },
        every: { type: 'string', pattern: DURATION_PATTERN, default: '5m' },
        threshold: { type: 'number', default: 2, minimum: 0, maximum: 10 },
        runs: { type: 'number', multipleOf: 1 },
        enabled: { type: 'boolean', default: true },
        hosts: { type: 'array', items: { type: 'string', enum: ['a', 'b'] }, default: ['a'] },
        names: { type: 'array', items: { type: 'string' } },
        nested: { type: 'object', properties: {} },
      },
      required: ['name', 'level', 'token', 'names'],
    }),
  ).toEqual({
    form: {
      fields: [
        { key: 'params.name', title: 'name', description: 'Entry name', required: true, text: {} },
        { key: 'params.owner', title: 'owner', text: { pattern: '^[a-z]+$' } },
        {
          key: 'params.level',
          title: 'level',
          select: { options: [{ value: 'warning' }, { value: 'critical' }], default: 'warning' },
        },
        { key: 'params.token', title: 'token', required: true, secret: {} },
        { key: 'params.from', title: 'from', date: {} },
        { key: 'params.every', title: 'every', duration: { default: '5m' } },
        {
          key: 'params.threshold',
          title: 'threshold',
          number: { default: 2, minimum: 0, maximum: 10 },
        },
        { key: 'params.runs', title: 'runs', number: { integer: true } },
        { key: 'params.enabled', title: 'enabled', confirm: { default: true } },
        {
          key: 'params.hosts',
          title: 'hosts',
          multiselect: { options: [{ value: 'a' }, { value: 'b' }], default: ['a'] },
        },
      ],
    },
  });
});
