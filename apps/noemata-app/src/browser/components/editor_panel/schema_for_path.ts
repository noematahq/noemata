import { secretDefinitionSchema } from '@noemata/frames-schema/secrets/secret_definition.ts';
import { ts, type JSONSchemaType, type Schema } from '@noemata/tinyschema';
import { frameDefinitionSchema } from '@noemata/frames-schema/document/frame_definition.ts';
import { pageDefinitionSchema } from '@noemata/frames-schema/document/page_definition.ts';
import { templatesFileDefinitionSchema } from '@noemata/frames-schema/templates/templates_file_definition.ts';
import { workflowsFileDefinitionSchema } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import {
  resourcesFileDefinitionOverrideSchema,
  resourcesFileDefinitionSchema,
} from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import {
  connectorsFileDefinitionOverrideSchema,
  connectorsFileDefinitionSchema,
} from '@noemata/frames-schema/connectors/connectors_file_definition.ts';
import {
  frameDefinitionOverrideSchema,
  workflowsFileDefinitionOverrideSchema,
  pageDefinitionOverrideSchema,
  templatesFileDefinitionOverrideSchema,
} from '@noemata/frames-schema/override/frame_definition_override.ts';
import { fileKindOf, overlayKindOf, type FileKind } from '@noemata/frames-store/file_kinds.ts';

/** Draft the project-local schemas target (matches `writeProjectSchemas`). */
const DRAFT = 'draft/2019-09' as const;

/**
 * Lazily compile a tinyschema document to a standalone JSON Schema, once per
 * kind. Importing this module never forces the block/expression unions to
 * initialize (the override schemas reference them) — see the schema init-order
 * note in `frame-overrides` design §5.2 / commit 3bf86ff5.
 */
function memoize(build: () => Schema): () => JSONSchemaType {
  let cached: JSONSchemaType | undefined;
  return () => (cached ??= ts.standalone(build(), { draft: DRAFT }));
}

/** The schema of each kind's base file. */
const BASE_SCHEMAS: Record<FileKind, () => JSONSchemaType> = {
  frame: memoize(() => frameDefinitionSchema),
  page: memoize(() => pageDefinitionSchema),
  templates: memoize(() => templatesFileDefinitionSchema),
  workflows: memoize(() => workflowsFileDefinitionSchema),
  resources: memoize(() => resourcesFileDefinitionSchema),
  connectors: memoize(() => connectorsFileDefinitionSchema),
  secret: memoize(() => secretDefinitionSchema),
};

/** The schema of each kind's `.overrides` overlay, for the kinds that take one. */
const OVERRIDE_SCHEMAS: Partial<Record<FileKind, () => JSONSchemaType>> = {
  frame: memoize(() => frameDefinitionOverrideSchema),
  page: memoize(() => pageDefinitionOverrideSchema),
  templates: memoize(() => templatesFileDefinitionOverrideSchema),
  workflows: memoize(() => workflowsFileDefinitionOverrideSchema),
  resources: memoize(() => resourcesFileDefinitionOverrideSchema),
  connectors: memoize(() => connectorsFileDefinitionOverrideSchema),
};

/**
 * The JSON Schema for a workspace file, selected by its file kind — the same
 * schema the CLI writes to `.data/schemas/` for editors on disk — or
 * `undefined` for a file of no kind, such as Markdown.
 */
export function schemaForPath(path: string): JSONSchemaType | undefined {
  const overlay = overlayKindOf(path);
  if (overlay !== null) {
    return OVERRIDE_SCHEMAS[overlay.kind]?.();
  }
  const base = fileKindOf(path);
  return base === null ? undefined : BASE_SCHEMAS[base.kind]();
}
