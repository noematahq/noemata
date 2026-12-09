import { expect, it } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { templateDefinitionWorkflowSchema } from '../templates/templates_definition.ts';
import {
  FORM_FIELD_KINDS,
  formConfigureSchema,
  formFieldsOf,
  formStepsOf,
} from './form_definition.ts';

const validator = createValidatorFromSchema(formConfigureSchema);

it('accepts a form and a wizard with every field kind', () => {
  const fields = [
    { key: 'name', title: 'Name', text: { placeholder: 'checkout' } },
    { key: 'threshold', number: { default: 2, minimum: 0, integer: true } },
    { key: 'from', date: { default: '2026-10-21' } },
    { key: 'every', duration: { default: '5m' } },
    { key: 'level', select: { options: [{ value: 'warning' }, { value: 'critical' }] } },
    { key: 'hosts', multiselect: { options: { '@expr/get_context': 'hosts' }, default: [] } },
    { key: 'enabled', confirm: { default: true } },
    { key: 'token', required: true, secret: {}, preview: { '@block/text': 'Paste a token' } },
  ];
  const wizard = {
    wizard: {
      steps: [
        { title: 'Basics', fields: fields.slice(0, 4) },
        { title: 'Rest', fields: fields.slice(4) },
      ],
      preview: { '@block/text': 'Preview' },
    },
  };
  expect(validator.validate({ form: { fields } }).errors).toEqual([]);
  expect(validator.validate(wizard).errors).toEqual([]);
  expect(
    formFieldsOf(wizard).map((field) => FORM_FIELD_KINDS.find((kind) => kind in field)),
  ).toEqual(['text', 'number', 'date', 'duration', 'select', 'multiselect', 'confirm', 'secret']);
});

it('rejects a field without a kind, with two kinds, or with an unknown property', () => {
  const valid = (fields: unknown[]) => validator.validate({ form: { fields } }).valid;
  expect([
    valid([{ key: 'a' }]),
    valid([{ key: 'a', text: {}, number: {} }]),
    valid([{ key: 'a', text: { size: 'lg' } }]),
    valid([{ key: '_a', text: {} }]),
    valid([{ key: 'a', select: {} }]),
  ]).toEqual([false, false, false, false, false]);
});

it('is accepted under a partial template', () => {
  const template = createValidatorFromSchema(templateDefinitionWorkflowSchema);
  expect(
    template.validate({
      partial: {
        parameters: { type: 'object', properties: { threshold: { type: 'number' } } },
        configure: { form: { fields: [{ key: 'threshold', number: {} }] } },
        template: { execute: { threshold: { from: 'logs', value: 'count()' } } },
      },
    }).errors,
  ).toEqual([]);
});

it('returns wizard steps and wraps a form in a Configure step', () => {
  const field = { key: 'service', text: {} };
  const preview = { '@block/text': 'Preview' };
  expect({
    wizard: formStepsOf({
      wizard: {
        steps: [
          { title: 'Scope', fields: [field] },
          { title: 'Threshold', fields: [] },
        ],
      },
    }),
    form: formStepsOf({ form: { fields: [field], preview } }),
  }).toEqual({
    wizard: [
      { title: 'Scope', fields: [field] },
      { title: 'Threshold', fields: [] },
    ],
    form: [
      {
        title: 'Configure',
        description: "Set the template's parameters.",
        fields: [field],
        preview,
      },
    ],
  });
});
