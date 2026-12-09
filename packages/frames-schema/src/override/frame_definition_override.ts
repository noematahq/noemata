import { atMostOneOf, ts } from '@noemata/tinyschema';
import { queryWhereExpressionSchema } from '@noemata/sql/structured_query.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BlockPageInput } from '@noemata/frames-schema/blocks/nodes/blocks/page/page_schema.ts';
import {
  pageContentSchema,
  sectionsSchema,
} from '@noemata/frames-schema/document/page_definition.ts';
import type { PageSection } from '@noemata/frames-schema/document/page_definition.ts';
import {
  frameOverridesDocument,
  NODE_ID_PATTERN,
  pageOverridesDocument,
  templatesOverridesDocument,
  workflowsOverridesDocument,
} from '../schema_documents.ts';
import type { FrameScope } from '../document/frame_definition.ts';
import { frameSettingsSchema, type FrameSettings } from '../document/frame_settings.ts';
import type {
  AuthoredWorkflowDefinition,
  WorkflowUseInput,
} from '../workflows/workflow_definition.ts';
import { workflowExecuteSchema, workflowUseInputSchema } from '../workflows/workflow_definition.ts';
import { workflowScheduleSchema } from '../workflows/workflow_schedule.ts';
import { workflowDurationSchema } from '../workflows/workflow_duration.ts';
import {
  VIEW_TABLE_ALIAS_PATTERN,
  viewImportDefinitionOverrideSchema,
  viewTableDefinitionOverrideSchema,
  type ViewImportDefinitionOverride,
  type ViewTableDefinitionOverride,
} from '../view/view_definition.ts';
import {
  templatesDefinitionSchema,
  pageTemplatesDefinitionSchema,
  workflowTemplatesDefinitionSchema,
  type WorkflowTemplatesDefinition,
  type PageTemplatesDefinition,
  type TemplatesDefinition,
} from '../templates/templates_definition.ts';
import { workflowThenSchema, type WorkflowThen } from '../workflows/workflow_then.ts';

/** Schema types for `.overrides` files. Overlay fields are optional and add or replace base fields. */

/** Partial view definition. Table and import entries merge by key and field. */
export interface ViewDefinitionOverride {
  imports?: Record<string, ViewImportDefinitionOverride>;
  tables?: Record<string, ViewTableDefinitionOverride>;
}

/** Templates keyed by name; an overlay replaces each named template. */
export type TemplatesDefinitionOverride = TemplatesDefinition;

/**
 * Scope fields a frame overlay can replace. The base frame retains its route
 * `params` because they declare its `{Name}` path segments.
 */
type FrameScopeOverride = Pick<FrameScope, 'where' | 'inherit'>;

/** Frame fields supported by a `*.frame.overrides.json` overlay. */
export interface FrameDefinitionOverride {
  $schema?: string;
  scope?: FrameScopeOverride;
  settings?: FrameSettings;
  view?: ViewDefinitionOverride;
}

/** Page routes supported by a page overlay. Named child sections replace by key. */
export interface PageRoutesOverride {
  default?: string;
  children?: Record<string, PageSection>;
}

/** Page fields supported by a `*.page.overrides.json` overlay. `page` replaces the base page. */
export interface PageDefinitionOverride {
  $schema?: string;
  title?: string;
  routes?: PageRoutesOverride;
  settings?: FrameSettings;
  templates?: PageTemplatesDefinition;
  page?: Block | BlockPageInput;
}

/**
 * Override of a `*.templates.json` file — the payload of a
 * `*.templates.overrides.json` overlay. Mirrors the file wrapper, but `templates`
 * is optional (an empty overlay is legal).
 */
export interface TemplatesFileDefinitionOverride {
  $schema?: string;
  templates?: TemplatesDefinitionOverride;
}

/**
 * Override of one named workflow — the per-name payload of a
 * `*.workflows.overrides.json` overlay. Named `then` maps merge by connection name; other present fields
 * replace their bases wholesale; presence decides, so `enabled: false` and
 * `schedule: false` are honored values. Overlays can enable a pack-shipped
 * workflow or change its parameters.
 */
export interface WorkflowDefinitionOverride {
  /** Merge named maps by connection name; a single connection replaces the previous value. */
  then?: WorkflowThen;
  title?: string;
  enabled?: boolean;
  schedule?: AuthoredWorkflowDefinition['schedule'];
  timeout?: AuthoredWorkflowDefinition['timeout'];
  execute?: Extract<AuthoredWorkflowDefinition, { execute: unknown }>['execute'];
  use?: WorkflowUseInput;
  /** Carried-state generation — an overlay that changes `execute`'s identity bumps it here. */
  version?: AuthoredWorkflowDefinition['version'];
}

/**
 * Override of a `*.workflows.json` file. A name present in the base merges
 * per field; a new name is taken whole and must then be a complete definition
 * — the merged file re-validates against the workflows schema.
 */
export interface WorkflowsFileDefinitionOverride {
  $schema?: string;
  workflows?: Record<string, WorkflowDefinitionOverride>;
  templates?: WorkflowTemplatesDefinition;
}

const viewDefinitionOverrideSchema = ts.exact<ViewDefinitionOverride>()(
  frameOverridesDocument.def(
    'ViewDefinitionOverride',
    ts.object(
      {
        imports: ts.object({}, { additionalProperties: viewImportDefinitionOverrideSchema }),
        tables: ts.object(
          {},
          {
            additionalProperties: viewTableDefinitionOverrideSchema,
            propertyNames: ts.string({ pattern: VIEW_TABLE_ALIAS_PATTERN.source }),
          },
        ),
      },
      { additionalProperties: false },
    ),
  ),
);

const frameScopeOverrideSchema = ts.exact<FrameScopeOverride>()(
  frameOverridesDocument.def(
    'FrameScopeOverride',
    ts.object(
      { where: queryWhereExpressionSchema, inherit: ts.boolean() },
      { additionalProperties: false },
    ),
  ),
);

/** JSON Schema for a `*.frame.overrides.json` overlay document. */
export const frameDefinitionOverrideSchema = ts.exact<FrameDefinitionOverride>()(
  frameOverridesDocument.def(
    'FrameDefinitionOverride',
    ts.object(
      {
        $schema: ts.string(),
        scope: frameScopeOverrideSchema,
        settings: frameSettingsSchema,
        view: viewDefinitionOverrideSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

/** JSON Schema for a `*.page.overrides.json` overlay document. */
export const pageDefinitionOverrideSchema = ts.exact<PageDefinitionOverride>()(
  pageOverridesDocument.def(
    'PageDefinitionOverride',
    ts.object(
      {
        $schema: ts.string(),
        title: ts.string(),
        // An overlay may declare no section at all, so `children` drops the
        // base's `minProperties`; its keys stay held to the same grammar, since
        // one becomes a URL segment either way.
        routes: ts.object(
          { default: ts.string(), children: sectionsSchema({ requireOne: false }) },
          { additionalProperties: false },
        ),
        settings: frameSettingsSchema,
        templates: pageTemplatesDefinitionSchema,
        page: pageContentSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

/** JSON Schema for a `*.templates.overrides.json` overlay document. */
export const templatesFileDefinitionOverrideSchema = ts.exact<TemplatesFileDefinitionOverride>()(
  templatesOverridesDocument.def(
    'TemplatesFileOverride',
    ts.object(
      {
        $schema: ts.string(),
        templates: templatesDefinitionSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

const workflowDefinitionOverrideSchema = ts.exact<WorkflowDefinitionOverride>()(
  workflowsOverridesDocument.def(
    'WorkflowDefinitionOverride',
    ts.object(
      {
        then: workflowThenSchema,
        title: ts.string(),
        enabled: ts.boolean(),
        schedule: ts.oneOf([ts.boolean(false), workflowScheduleSchema]),
        timeout: workflowDurationSchema,
        execute: workflowExecuteSchema,
        use: workflowUseInputSchema,
        version: ts.number({ minimum: 1, multipleOf: 1 }),
      },
      { additionalProperties: false, ...atMostOneOf(['execute', 'use']) },
    ),
  ),
);

/** JSON Schema for a `*.workflows.overrides.json` overlay document. */
export const workflowsFileDefinitionOverrideSchema = ts.exact<WorkflowsFileDefinitionOverride>()(
  workflowsOverridesDocument.def(
    'WorkflowsFileOverride',
    ts.object(
      {
        $schema: ts.string(),
        templates: ts.lazy(() => workflowTemplatesDefinitionSchema),
        workflows: ts.object(
          {},
          {
            additionalProperties: workflowDefinitionOverrideSchema,
            propertyNames: ts.string({ pattern: NODE_ID_PATTERN.source }),
          },
        ),
      },
      { additionalProperties: false },
    ),
  ),
);
