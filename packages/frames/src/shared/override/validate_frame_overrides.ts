import { resourcesFileDefinitionOverrideSchema } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { connectorsFileDefinitionOverrideSchema } from '@noemata/frames-schema/connectors/connectors_file_definition.ts';
import {
  frameDefinitionOverrideSchema,
  pageDefinitionOverrideSchema,
  templatesFileDefinitionOverrideSchema,
  workflowsFileDefinitionOverrideSchema,
} from '@noemata/frames-schema/override/frame_definition_override.ts';
import { fileSchemaCheck } from '../store/collect_schema_issues.ts';

/**
 * Validates an overlay document against its override schema (design
 * §5.3, first pass): good pointers into the *overlay* file, catches typos,
 * drives editor diagnostics. The second pass — the base ⊕ overlay merge against
 * the real `frameDefinitionSchema` — happens for free when the merged document
 * is loaded (`validateAll`/`resolveView` validate the loaded definition).
 * Each check throws {@link FrameValidationError} keyed to the overlay path.
 */
export const validateFrameOverride = fileSchemaCheck(
  frameDefinitionOverrideSchema,
  'FrameDefinitionOverride',
);

/** {@link validateFrameOverride} for a `*.page.overrides.json` overlay. */
export const validatePageOverride = fileSchemaCheck(
  pageDefinitionOverrideSchema,
  'PageDefinitionOverride',
);

/** {@link validateFrameOverride} for a `*.templates.overrides.json` overlay. */
export const validateTemplatesOverride = fileSchemaCheck(
  templatesFileDefinitionOverrideSchema,
  'TemplatesFileOverride',
);

/** {@link validateFrameOverride} for a `*.workflows.overrides.json` overlay. */
export const validateWorkflowsOverride = fileSchemaCheck(
  workflowsFileDefinitionOverrideSchema,
  'WorkflowsFileOverride',
);

/** {@link validateFrameOverride} for a `*.resources.overrides.json` overlay. */
export const validateResourcesOverride = fileSchemaCheck(
  resourcesFileDefinitionOverrideSchema,
  'ResourcesFileOverride',
);

/** {@link validateFrameOverride} for a `*.connectors.overrides.json` overlay. */
export const validateConnectorsOverride = fileSchemaCheck(
  connectorsFileDefinitionOverrideSchema,
  'ConnectorsFileOverride',
);
