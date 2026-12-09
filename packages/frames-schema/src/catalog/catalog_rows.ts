import { ts, type JSONSchemaObjectType, type Schema } from '@noemata/tinyschema';
import type { TableDeclaration } from '@noemata/db/resources/table_declaration.ts';
import type { AbstractBlock } from '../blocks/block.ts';
import type { WorkflowDefinition } from '../workflows/workflow_definition.ts';
import type { TemplateKind } from '../templates/templates_definition.ts';
import type { FormConfigure, FormStep } from '../forms/form_definition.ts';
import type { CredentialAvailability } from '../secrets/credential_availability.ts';
import type { EvaluatedKindEntry } from '../db/resources/resource_entry_fields.ts';
import type { ViewLevelBody } from '../view/view_from.ts';

/** The columns that identify the file and entry of every catalog row. */
export interface CatalogFileFields {
  /**
   * `<workspace path>#<name>` for an entry, `<workspace path>#/<kind>/<name>`
   * for a template, or the workspace path for a secret declaration or a
   * file-level error row.
   */
  Ref: string;
  /** The entry key, or the file name without its kind suffix for a file-level row. */
  Name: string;
  /** Workspace path of the defining file. */
  Path: string;
  /**
   * Frame ID of the defining file: the deepest frame at or above
   * the file. `null` when no frame is at or above the file, or when the frame's
   * route has an unbound `{Name}` segment.
   */
  FrameId: string | null;
  /** Route of the frame associated with the defining file, or `null` when no frame is at or above the file. */
  Route: string | null;
  /**
   * Frame ID that owns the defining file: the frame above the `+` segment for
   * a file in a `+` layer, or the file's frame otherwise. `''` when no frame is
   * at or above the file, and `null` when the owner's route has an unbound
   * `{Name}` segment.
   */
  OwnerFrameId: string | null;
  /** Whether the defining file is in a local directory. */
  Local: boolean;
}

/**
 * A catalog row with the columns `F`. `Error` is `null` when listing succeeds.
 * On an error row, `Error` contains one message per line, and columns in `F`
 * are `null` when listing could not produce their values.
 */
export type CatalogRowOf<F> =
  | (CatalogFileFields & F & { Error: null })
  | (CatalogFileFields & { [K in keyof F]: F[K] | null } & { Error: string });

/** A row of any catalog. */
export type CatalogFileRow = CatalogFileFields & { Error: string | null };

/** The columns used for catalog entries with an `enabled` field. */
export interface CatalogEntryFields {
  Enabled: boolean;
  /**
   * `added` or `modified` when `plan: true` reports that a publication
   * preview adds the entry or finds a different definition key. `null` when
   * the key matches the served revision, the entry is local, or no preview
   * was requested.
   */
  Change: 'added' | 'modified' | null;
}

/** A catalog row for an entry defined under a key in its file. */
export type CatalogRow = CatalogRowOf<CatalogEntryFields>;

/** A secret declaration row. Credential values are not included. */
export type SecretCatalogRow = CatalogRowOf<{
  /** See {@link CatalogEntryFields.Change}. */
  Change: 'added' | 'modified' | null;
  Description: string | null;
  /** `managed` for a credential in a credential store, `env` for an environment variable. */
  Source: 'managed' | 'env';
  /** The managed revision that the declaration selects, or `null` for an environment source. */
  Revision: string | null;
  /** The environment variable that the declaration reads, or `null` for a managed source. */
  Env: string | null;
  /**
   * Whether the host can resolve the value: `available`, `missing`, `deleted`
   * for a deleted managed revision, or `unavailable` when the host has no
   * credential store for the scope or does not allow environment secrets.
   * `null` when the check failed.
   */
  Status: CredentialAvailability;
}>;

/**
 * The fields of a workflow row whose resolved definition has the type
 * `Definition` and whose guide block has the type `Guide`.
 */
export type WorkflowCatalogFields<Definition, Guide> = CatalogEntryFields & {
  Title: string;
  Description: string | null;
  /**
   * The block for the `guide`: `@block/md` for Markdown, `@block/use_lazy` for
   * `{ use }`, or `null` when the workflow has no guide.
   */
  GuideBlock: Guide | null;
  /** `pipeline` for authored steps, otherwise the detector kind. */
  Kind: string;
  /** Whether `execute` defines a detection. */
  Detection: boolean;
  /**
   * Route pattern of the page the detection describes, `{Column}` segments
   * included: the authored `observed_route`, or the descendant route of the
   * host frame whose parameters all appear in `group_by`. `null` for a
   * pipeline, a detection that observes no page, or a workflow no frame hosts.
   */
  ObservedRoute: string | null;
  /** Whether the workflow carries state between runs. */
  Stateful: boolean;
  /** `false` only when `schedule` is `false`. */
  Scheduled: boolean;
  /** The schedule as a short phrase, e.g. `every 5m`, `daily at 07:00`, or `off`. */
  Schedule: string;
  /** Milliseconds between runs of a duration schedule; `null` for a calendar schedule or none. */
  IntervalMs: number | null;
  /** The resolved definition. */
  Definition: Definition;
};

/** A workflow, as listed by `@expr/from_workflows` and `workflow list`. */
export type WorkflowCatalogRow = CatalogRowOf<
  WorkflowCatalogFields<WorkflowDefinition, AbstractBlock>
>;

/**
 * A resolved resources-file entry: `enabled` and the fields of its kind after
 * its template (`use`) and `.overrides.json` apply, with resource expressions
 * evaluated. A rollup lists its `variants`; an inline view has its `name` and
 * resolved `query`; a table declaration has its fields and its `name`.
 */
export type ResourceCatalogDefinition = { enabled: boolean } & (
  | EvaluatedKindEntry
  | { inline_view: { name: string; query: ViewLevelBody } }
  | { table: TableDeclaration & { name: string } }
);

/** A resources-file entry, as listed by `@expr/from_resources` and `resource list`. */
export type ResourceCatalogRow = CatalogRowOf<
  CatalogEntryFields & {
    Kind: 'column' | 'projection' | 'rollup' | 'inline_view' | 'table';
    /**
     * Alias of a table in the host frame's view, the name an inline view
     * defines, or the name of a declared table, qualified with its database
     * when the declaration names one.
     */
    Table: string;
    /**
     * `<frame>#<Table>`, with the frame hosting the file. For a `column`,
     * `projection`, or `rollup` entry, the view table the entry binds to.
     */
    Binding: string;
    /** Whether publication can serve the revision before installation finishes. */
    Async: boolean;
    /**
     * Frame IDs of the frames whose views import the file's host frame,
     * directly or through other imports, with the host frame itself, sorted.
     * These frames' routes can run statements that the entry serves.
     */
    Importers: string[];
    /** The resolved definition. */
    Definition: ResourceCatalogDefinition;
  }
>;

/** A connectors-file entry, as listed by `@expr/from_connectors` and `connector list`. */
export type ConnectorCatalogRow = CatalogRowOf<
  CatalogEntryFields & {
    /** The template the entry uses, or `null` for an inline definition. */
    Template: string | null;
    Description: string | null;
  }
>;

/** A template, as listed by `@expr/from_templates`. */
export type TemplateCatalogRow = CatalogRowOf<{
  /** The section that declares the template. */
  Kind: TemplateKind;
  /** Connector body `description`, or `parameters.description` for a partial template. */
  Description: string | null;
  /** The JSON Schema of a partial template's parameters, or `null` for a reference template. */
  Parameters: JSONSchemaObjectType | null;
  /**
   * The authored `configure` or a form derived from `parameters` when omitted.
   * `null` for a reference template.
   */
  Configure: FormConfigure | null;
  /**
   * Wizard steps, or one `Configure` step for a form.
   * Empty for reference templates; `null` for error rows.
   */
  Steps: FormStep[] | null;
}>;

const nullable = <T>(schema: Schema<T>) => ts.oneOf([schema, ts.null()]);

const nullableString = nullable(ts.string());

const catalogFileFields = {
  Ref: ts.string(),
  Name: ts.string(),
  Path: ts.string(),
  FrameId: nullableString,
  Route: nullableString,
  OwnerFrameId: nullableString,
  Local: ts.boolean(),
};

const changeField = nullable(ts.string({ enum: ts.enum('added', 'modified') }));

const workflowFields = {
  Enabled: ts.boolean(),
  Change: changeField,
  Title: ts.string(),
  Description: nullableString,
  GuideBlock: nullable(
    ts.raw<AbstractBlock>({ type: 'object', description: 'A block that renders the guide.' }),
  ),
  Kind: ts.string(),
  Detection: ts.boolean(),
  ObservedRoute: nullable(ts.string()),
  Stateful: ts.boolean(),
  Scheduled: ts.boolean(),
  Schedule: ts.string(),
  IntervalMs: nullable(ts.number()),
  Definition: ts.raw<WorkflowDefinition>({
    type: 'object',
    description: 'The resolved workflow definition.',
  }),
};

export const workflowCatalogRowSchema = ts.exact<WorkflowCatalogRow>()(
  ts.oneOf([
    ts.robject({ ...catalogFileFields, ...workflowFields, Error: ts.null() }),
    ts.robject({
      ...catalogFileFields,
      Enabled: nullable(workflowFields.Enabled),
      Change: workflowFields.Change,
      Title: nullable(workflowFields.Title),
      Description: workflowFields.Description,
      GuideBlock: workflowFields.GuideBlock,
      Kind: nullable(workflowFields.Kind),
      Detection: nullable(workflowFields.Detection),
      ObservedRoute: workflowFields.ObservedRoute,
      Stateful: nullable(workflowFields.Stateful),
      Scheduled: nullable(workflowFields.Scheduled),
      Schedule: nullable(workflowFields.Schedule),
      IntervalMs: workflowFields.IntervalMs,
      Definition: nullable(workflowFields.Definition),
      Error: ts.string(),
    }),
  ]),
);

const resourceFields = {
  Enabled: ts.boolean(),
  Change: changeField,
  Kind: ts.string({ enum: ts.enum('column', 'projection', 'rollup', 'inline_view', 'table') }),
  Table: ts.string(),
  Binding: ts.string(),
  Async: ts.boolean(),
  Importers: ts.array(ts.string()),
  Definition: ts.raw<ResourceCatalogDefinition>({
    type: 'object',
    description: 'The resolved resources-file entry.',
  }),
};

export const resourceCatalogRowSchema = ts.exact<ResourceCatalogRow>()(
  ts.oneOf([
    ts.robject({ ...catalogFileFields, ...resourceFields, Error: ts.null() }),
    ts.robject({
      ...catalogFileFields,
      Enabled: nullable(resourceFields.Enabled),
      Change: resourceFields.Change,
      Kind: nullable(resourceFields.Kind),
      Table: nullable(resourceFields.Table),
      Binding: nullable(resourceFields.Binding),
      Async: nullable(resourceFields.Async),
      Importers: nullable(resourceFields.Importers),
      Definition: nullable(resourceFields.Definition),
      Error: ts.string(),
    }),
  ]),
);

const connectorFields = {
  Enabled: ts.boolean(),
  Change: changeField,
  Template: nullableString,
  Description: nullableString,
};

export const connectorCatalogRowSchema = ts.exact<ConnectorCatalogRow>()(
  ts.oneOf([
    ts.robject({ ...catalogFileFields, ...connectorFields, Error: ts.null() }),
    ts.robject({
      ...catalogFileFields,
      ...connectorFields,
      Enabled: nullable(connectorFields.Enabled),
      Error: ts.string(),
    }),
  ]),
);

const secretFields = {
  Change: changeField,
  Description: nullableString,
  Source: ts.string({ enum: ts.enum('managed', 'env') }),
  Revision: nullableString,
  Env: nullableString,
  Status: ts.string({ enum: ts.enum('available', 'missing', 'deleted', 'unavailable') }),
};

export const secretCatalogRowSchema = ts.exact<SecretCatalogRow>()(
  ts.oneOf([
    ts.robject({ ...catalogFileFields, ...secretFields, Error: ts.null() }),
    ts.robject({
      ...catalogFileFields,
      ...secretFields,
      Source: nullable(secretFields.Source),
      Status: nullable(secretFields.Status),
      Error: ts.string(),
    }),
  ]),
);
