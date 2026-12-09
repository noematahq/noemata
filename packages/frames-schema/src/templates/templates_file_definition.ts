import { ts } from '@noemata/tinyschema';
import { templatesDocument } from '../schema_documents.ts';
import { provenanceSchema, type Provenance } from '../document/provenance.ts';
import { templatesDefinitionSchema, type TemplatesDefinition } from './templates_definition.ts';

/**
 * A `*.templates.json` file: a reusable bundle of template definitions
 * addressable by `<file-id>#<template-name>` from frames.
 */
export interface TemplatesFileDefinition {
  /** Relative path to the generated schema in `.data/schemas/templates.json`. */
  $schema?: string;
  /** The integration whose pack installed the file. A file without the field was written by a user. */
  provenance?: Provenance;
  templates: TemplatesDefinition;
}

export const templatesFileDefinitionSchema = ts.exact<TemplatesFileDefinition>()(
  templatesDocument.def(
    'TemplatesFile',
    ts.object(
      { $schema: ts.string(), provenance: provenanceSchema, templates: templatesDefinitionSchema },
      { required: ['templates'], additionalProperties: false },
    ),
  ),
);
