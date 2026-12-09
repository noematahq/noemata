import { describe, expect, it } from 'vitest';
import { createValidatorFromSchema, type Schema } from '@noemata/tinyschema';
import { connectorsFileDefinitionSchema } from '@noemata/frames-schema/connectors/connectors_file_definition.ts';
import { resourcesFileDefinitionSchema } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { frameDefinitionSchema } from '@noemata/frames-schema/document/frame_definition.ts';
import { pageDefinitionSchema } from '@noemata/frames-schema/document/page_definition.ts';
import {
  frameDefinitionOverrideSchema,
  workflowsFileDefinitionOverrideSchema,
} from '@noemata/frames-schema/override/frame_definition_override.ts';
import { templatesFileDefinitionSchema } from '@noemata/frames-schema/templates/templates_file_definition.ts';
import { workflowsFileDefinitionSchema } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';

const PROVENANCE = { provenance: { integration: { id: 'acme' } } };

/** A minimal valid document of each authored kind. */
const DOCUMENTS: Record<string, [Schema, Record<string, unknown>]> = {
  frame: [frameDefinitionSchema, { view: { tables: {} } }],
  page: [pageDefinitionSchema, { title: 'Acme', page: { '@block/fragment': null } }],
  templates: [templatesFileDefinitionSchema, { templates: {} }],
  workflows: [workflowsFileDefinitionSchema, { workflows: {} }],
  resources: [resourcesFileDefinitionSchema, { resources: {} }],
  connectors: [connectorsFileDefinitionSchema, { connectors: {} }],
};

function valid(schema: Schema, value: unknown): boolean {
  return createValidatorFromSchema(schema, { $id: 'Document' }).validate(value).valid;
}

describe('provenance', () => {
  it('is accepted on every authored kind with the integration arm only', () => {
    expect(
      Object.fromEntries(
        Object.entries(DOCUMENTS).map(([kind, [schema, document]]) => [
          kind,
          {
            stamped: valid(schema, { ...document, ...PROVENANCE }),
            plain: valid(schema, document),
            noId: valid(schema, { ...document, provenance: { integration: {} } }),
            otherArm: valid(schema, { ...document, provenance: { user: {} } }),
          },
        ]),
      ),
    ).toEqual(
      Object.fromEntries(
        Object.keys(DOCUMENTS).map((kind) => [
          kind,
          { stamped: true, plain: true, noId: false, otherArm: false },
        ]),
      ),
    );
  });

  it('is rejected on overlays', () => {
    expect({
      frame: valid(frameDefinitionOverrideSchema, PROVENANCE),
      workflows: valid(workflowsFileDefinitionOverrideSchema, PROVENANCE),
    }).toEqual({ frame: false, workflows: false });
  });
});
