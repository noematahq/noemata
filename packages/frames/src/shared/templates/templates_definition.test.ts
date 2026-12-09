import { expect, it } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import {
  resourcesFileDefinitionSchema,
  resourcesFileDefinitionOverrideSchema,
} from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { pageDefinitionSchema } from '@noemata/frames-schema/document/page_definition.ts';
import { frameDefinitionSchema } from '@noemata/frames-schema/document/frame_definition.ts';
import {
  frameDefinitionOverrideSchema,
  pageDefinitionOverrideSchema,
  workflowsFileDefinitionOverrideSchema,
} from '@noemata/frames-schema/override/frame_definition_override.ts';
import {
  connectorsFileDefinitionSchema,
  connectorsFileDefinitionOverrideSchema,
} from '@noemata/frames-schema/connectors/connectors_file_definition.ts';
import { workflowsFileDefinitionSchema } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import { templateDefinitionWorkflowSchema } from '@noemata/frames-schema/templates/templates_definition.ts';

const resources = [resourcesFileDefinitionSchema, resourcesFileDefinitionOverrideSchema].map(
  (schema) => createValidatorFromSchema(schema),
);
const pages = [pageDefinitionSchema, pageDefinitionOverrideSchema].map((schema) =>
  createValidatorFromSchema(schema),
);

it('restricts resources files and overrides to resource templates', () => {
  const templates = {
    resources: { example: { reference: { column: { table: 'logs', expression: 'message' } } } },
  };
  for (const validator of resources) {
    expect(validator.validate({ resources: {}, templates }).valid).toBe(true);
    expect(
      Object.fromEntries(
        ['blocks', 'expressions', 'workflows'].map((kind) => [
          kind,
          validator.validate({ resources: {}, templates: { ...templates, [kind]: {} } }).valid,
        ]),
      ),
    ).toEqual({ blocks: false, expressions: false, workflows: false });
  }
});

it('restricts pages and overrides to block and expression templates', () => {
  const document = {
    title: 'Test',
    page: { '@block/text': 'Hello' },
    templates: { blocks: {}, expressions: {} },
  };
  for (const validator of pages) {
    expect(validator.validate(document).valid).toBe(true);
    expect(
      Object.fromEntries(
        ['resources', 'workflows'].map((kind) => [
          kind,
          validator.validate({ ...document, templates: { ...document.templates, [kind]: {} } })
            .valid,
        ]),
      ),
    ).toEqual({ resources: false, workflows: false });
  }
});

it('rejects blocks as workflow bodies', () => {
  const validator = createValidatorFromSchema(templateDefinitionWorkflowSchema);
  expect(validator.validate({ reference: { '@block/text': 'Hello' } }).valid).toBe(false);
});

it.each([
  {
    kind: 'frame',
    schemas: [frameDefinitionSchema, frameDefinitionOverrideSchema],
    root: { view: { tables: {} } },
    allowed: [],
  },
  {
    kind: 'workflows',
    schemas: [workflowsFileDefinitionSchema, workflowsFileDefinitionOverrideSchema],
    root: { workflows: {} },
    allowed: ['blocks', 'expressions', 'workflows'],
  },
  {
    kind: 'connectors',
    schemas: [connectorsFileDefinitionSchema, connectorsFileDefinitionOverrideSchema],
    root: { connectors: {} },
    allowed: ['connectors'],
  },
])('restricts templates in $kind files and overrides', ({ schemas, root, allowed }) => {
  const kinds = ['blocks', 'expressions', 'workflows', 'resources', 'connectors'];
  for (const schema of schemas) {
    const validator = createValidatorFromSchema(schema);
    expect(validator.validate(root).valid).toBe(true);
    expect(
      Object.fromEntries(
        kinds.map((kind) => [
          kind,
          validator.validate({ ...root, templates: { [kind]: {} } }).valid,
        ]),
      ),
    ).toEqual(Object.fromEntries(kinds.map((kind) => [kind, new Set<string>(allowed).has(kind)])));
  }
});
