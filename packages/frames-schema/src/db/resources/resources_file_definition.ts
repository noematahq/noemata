import { atMostOneOf, ts, type Definition, type Schema } from '@noemata/tinyschema';
import type { IndexKind, RollupField, RollupVariant } from '@noemata/db/resources/db_resource.ts';
import type { TableDeclaration, TableRetention } from '@noemata/db/resources/table_declaration.ts';
import {
  NODE_ID_PATTERN,
  resourcesDocument,
  resourcesOverridesDocument,
} from '../../schema_documents.ts';
import {
  resourceTemplatesDefinitionSchema,
  type ResourceTemplatesDefinition,
} from '../../templates/templates_definition.ts';
import { provenanceSchema, type Provenance } from '../../document/provenance.ts';
import { asResourceExpressibleSchema, type ResourceExpressible } from './resource_expression.ts';
import { inlineViewQuerySchema, type InlineViewQuery } from './inline_view_query.ts';
import { RESOURCE_FIELD_SCHEMAS } from './resource_entry_fields.ts';
import { TABLE_FIELD_SCHEMAS } from './table_declaration_schema.ts';

/** Fields shared by all resource entries. */
interface ResourceEntryFields {
  /** Whether publication can finish before mutations and backfill complete. Defaults to `false`. */
  async?: ResourceExpressible<boolean>;
}

/** Fields of the entries that add an object to a table. */
export interface TableEntryFields extends ResourceEntryFields {
  /** A table alias of the host frame's view, such as `spans`. */
  table: ResourceExpressible<string>;
}

/** An authored `column` entry. */
export interface ColumnEntry extends TableEntryFields {
  /** Row expression, such as `ResourceAttributes['k8s.pod.name']`. */
  expression: ResourceExpressible<string>;
  /** Stored column type in the driver's SQL. */
  type?: ResourceExpressible<string>;
  /**
   * A skip index over the expression. A resource expression evaluates to an
   * index kind, or to `null` for an entry that declares no index. The file
   * accepts no literal `null`: an entry without an index omits the field.
   */
  index?: ResourceExpressible<IndexKind>;
}

/** An authored `projection` entry. */
export interface ProjectionEntry extends TableEntryFields {
  /** Row expressions the projection sorts by, such as `ServiceName`. */
  order_by: ResourceExpressible<string[]>;
  /** Row expressions the projection stores; ordinary table columns when absent. */
  columns?: ResourceExpressible<string[]>;
}

/** An authored `rollup` entry. */
export interface RollupEntry extends ResourceEntryFields {
  /** A table alias of the host frame's view, such as `spans`. */
  from: ResourceExpressible<string>;
  /** Physical columns, view row scalars, or row expressions defined under `as`. */
  dimensions: ResourceExpressible<RollupField[]>;
  /** View measures, aggregate scalars, or aggregate expressions defined under `as`. */
  measures: ResourceExpressible<RollupField[]>;
  /** Row condition over the view table. */
  where?: ResourceExpressible<string>;
  /** Rollup variants keyed by name. */
  variants: ResourceExpressible<Record<string, RollupVariant>>;
}

/**
 * An authored `inline_view` entry: a named query that a view table of the
 * host frame reads through its `from`. The query compiles in place of the
 * name; no database object is installed.
 */
export interface InlineViewEntry {
  /** The name a view table's `from` reads. Defaults to the entry key. */
  name?: string;
  /**
   * SQL text, a structured query, or a resource expression that evaluates to
   * either form. Structured queries accept resource expressions in `from`
   * slots, `with` CTE bodies, and clause values.
   */
  query: InlineViewQuery;
}

/**
 * An authored `table` entry: the columns of a physical table, and whether
 * publication creates and alters the table. `managed` and `retention` accept
 * a resource expression. Every other field is a literal.
 */
export interface TableEntry extends Omit<TableDeclaration, 'managed' | 'retention'> {
  /** Whether publication creates and alters the table. */
  managed: ResourceExpressible<boolean>;
  /**
   * Declares when rows expire. A resource expression evaluates to a retention
   * or to `null`, which means the entry declares no retention. Omit the field
   * to declare no retention literally.
   */
  retention?: ResourceExpressible<TableRetention>;
}

/** A resource entry of one kind. */
export type ResourceKindEntry =
  { column: ColumnEntry } | { projection: ProjectionEntry } | { rollup: RollupEntry };

/** Reference to a resource template, with optional parameter values. */
export type ResourceUseInput =
  | string
  | {
      ref: string;
      /** Parameter values, validated against the template's parameters. */
      params?: Record<string, unknown>;
      /** Whether publication can return before installing the template's resources. Defaults to `false`. */
      async?: boolean;
    };

/** Field of every resources file entry, beside its kind or `use`. */
interface ResourceEntryState {
  /**
   * Whether the deployment installs the resource: a boolean, or a resource
   * expression that evaluates to one. A disabled entry is validated and not
   * installed; publication retires a resource it installed earlier. A
   * disabled inline view is not read, and a disabled table declaration is not
   * checked against other declarations. An `.overrides` overlay can enable an
   * entry a pack ships.
   */
  enabled: ResourceExpressible<boolean>;
}

/**
 * Resources file entry: a resource of one kind, an inline view, a table
 * declaration, or a use of a resource template.
 */
export type ResourceEntryDefinition = ResourceEntryState &
  (
    | ResourceKindEntry
    | { inline_view: InlineViewEntry }
    | { table: TableEntry }
    | { use: ResourceUseInput }
  );

/** The resource a resource template defines. */
export type ResourceTemplate = ResourceKindEntry;

/** Database resource declarations keyed by entry name. */
export interface ResourcesFileDefinition {
  /**
   * Relative path to the generated schema in `.data/schemas/resources.json`.
   */
  $schema?: string;
  /** The integration whose pack installed the file. A file without the field was written by a user. */
  provenance?: Provenance;
  resources: Record<string, ResourceEntryDefinition>;
  /** Templates available only within this file. */
  templates?: ResourceTemplatesDefinition;
}

const RESOURCE_KINDS = ['column', 'projection', 'rollup'] as const;

/** The keys that name an entry's kind: the resource kinds, `inline_view`, and `table`. */
export const RESOURCE_ENTRY_KINDS = [...RESOURCE_KINDS, 'inline_view', 'table'] as const;

const expressible = <T>(name: string, schema: Schema<T>) =>
  asResourceExpressibleSchema(`Resource${name}`, schema);

const fields = RESOURCE_FIELD_SCHEMAS;

const entryFieldSchemas = {
  table: expressible('Table', fields.table),
  async: expressible('Async', fields.async),
};

const columnProperties = {
  ...entryFieldSchemas,
  expression: expressible('Expression', fields.expression),
  type: expressible('ColumnType', fields.type),
  index: expressible('IndexKind', fields.index),
};

const projectionProperties = {
  ...entryFieldSchemas,
  order_by: expressible('OrderBy', fields.order_by),
  columns: expressible('Columns', fields.columns),
};

const rollupProperties = {
  from: expressible('From', fields.from),
  async: entryFieldSchemas.async,
  dimensions: expressible('Dimensions', fields.dimensions),
  measures: expressible('Measures', fields.measures),
  where: expressible('Where', fields.where),
  variants: expressible('Variants', fields.variants),
};

const columnEntrySchema = ts.exact<ColumnEntry>()(
  resourcesDocument.def(
    'ColumnEntry',
    ts.object(columnProperties, {
      required: ['table', 'expression'],
      additionalProperties: false,
    }),
  ),
);

const projectionEntrySchema = ts.exact<ProjectionEntry>()(
  resourcesDocument.def(
    'ProjectionEntry',
    ts.object(projectionProperties, {
      required: ['table', 'order_by'],
      additionalProperties: false,
    }),
  ),
);

const rollupEntrySchema = ts.exact<RollupEntry>()(
  resourcesDocument.def(
    'RollupEntry',
    ts.object(rollupProperties, {
      required: ['from', 'dimensions', 'measures', 'variants'],
      additionalProperties: false,
    }),
  ),
);

const inlineViewProperties = {
  name: ts.string({ pattern: NODE_ID_PATTERN.source }),
  query: inlineViewQuerySchema,
};

const inlineViewEntrySchema = ts.exact<InlineViewEntry>()(
  resourcesDocument.def(
    'InlineViewEntry',
    ts.object(inlineViewProperties, { required: ['query'], additionalProperties: false }),
  ),
);

const tableProperties = {
  ...TABLE_FIELD_SCHEMAS,
  managed: expressible('Managed', TABLE_FIELD_SCHEMAS.managed),
  retention: expressible('Retention', TABLE_FIELD_SCHEMAS.retention),
};

const tableEntrySchema = ts.exact<TableEntry>()(
  resourcesDocument.def(
    'TableEntry',
    ts.object(tableProperties, { required: ['managed', 'columns'], additionalProperties: false }),
  ),
);

// `params` is an open `Record<string, unknown>`; a Definition annotation keeps
// that boundary typed without asking `ts.exact` to equate `ts.any()` to unknown.
const resourceUseSchema: Definition<ResourceUseInput> = resourcesDocument.def(
  'ResourceUse',
  ts.oneOf([
    ts.string({ minLength: 1 }),
    ts.object(
      {
        ref: ts.string({ minLength: 1 }),
        params: ts.object({}, { additionalProperties: ts.any() }),
        async: ts.boolean(),
      },
      { required: ['ref'], additionalProperties: false },
    ),
  ]),
);

const kindSchemas = {
  column: columnEntrySchema,
  projection: projectionEntrySchema,
  rollup: rollupEntrySchema,
};

// One closed object keeps field errors at the offending field. `anyOf` with
// `atMostOneOf` requires exactly one key while preserving the union type. A
// `oneOf` per kind reports errors against the last variant instead.
function exactlyOneOf<T>(
  keys: readonly string[],
  properties: Record<string, Schema>,
  required: string[],
): Schema<T> {
  return ts.allOf([
    ts.object(properties, { required, additionalProperties: false, ...atMostOneOf([...keys]) }),
    ts.raw<T>({
      anyOf: keys.map((key) => ({ type: 'object', properties: {}, required: [key] })),
    }),
  ]) as Schema<T>;
}

const enabledSchema = ts.boolean({
  description:
    'Whether the deployment installs the resource. A disabled entry is validated and not installed.',
});

/** `enabled` of a resources file entry: a boolean, or a resource expression that evaluates to one. */
const expressibleEnabledSchema = expressible('Enabled', enabledSchema);

/** A resource entry of one kind. */
export const resourceKindEntrySchema: Definition<ResourceKindEntry> = resourcesDocument.def(
  'ResourceKindEntry',
  exactlyOneOf<ResourceKindEntry>(RESOURCE_KINDS, kindSchemas, []),
);

const resourceEntrySchema: Definition<ResourceEntryDefinition> = resourcesDocument.def(
  'ResourceEntry',
  exactlyOneOf<ResourceEntryDefinition>(
    [...RESOURCE_ENTRY_KINDS, 'use'],
    {
      ...kindSchemas,
      inline_view: inlineViewEntrySchema,
      table: tableEntrySchema,
      use: resourceUseSchema,
      enabled: expressibleEnabledSchema,
    },
    ['enabled'],
  ),
);

const entryNamesSchema = ts.string({ pattern: NODE_ID_PATTERN.source });

// Annotated rather than ts.exact: an index-signature map from
// additionalProperties doesn't infer exactly, as for the workflows map.
const resourceEntriesSchema: Definition<Record<string, ResourceEntryDefinition>> =
  resourcesDocument.def(
    'ResourceEntries',
    ts.object({}, { additionalProperties: resourceEntrySchema, propertyNames: entryNamesSchema }),
  );

export const resourcesFileDefinitionSchema = ts.exact<ResourcesFileDefinition>()(
  resourcesDocument.def(
    'ResourcesFile',
    ts.object(
      {
        $schema: ts.string(),
        provenance: provenanceSchema,
        resources: resourceEntriesSchema,
        templates: ts.lazy(() => resourceTemplatesDefinitionSchema),
      },
      { required: ['resources'], additionalProperties: false },
    ),
  ),
);

/**
 * Sets `enabled`, the fields to update on a same-kind entry, or a `use` that
 * replaces the entry's resource. An override names at least one of them and
 * at most one of the kinds and `use`.
 */
export interface ResourceEntryOverride {
  /** A boolean. It replaces the entry's `enabled`, including a resource expression. */
  enabled?: boolean;
  column?: Partial<ColumnEntry>;
  projection?: Partial<ProjectionEntry>;
  rollup?: Partial<RollupEntry>;
  inline_view?: Partial<InlineViewEntry>;
  table?: Partial<TableEntry>;
  use?: ResourceUseInput;
}

/**
 * Defines resource overrides. Same-kind entries merge fields; other entries
 * replace or add a full entry. The merged file must satisfy the resources schema.
 */
export interface ResourcesFileDefinitionOverride {
  $schema?: string;
  resources?: Record<string, ResourceEntryOverride>;
  templates?: ResourceTemplatesDefinition;
}

const resourceEntryOverrideSchema: Definition<ResourceEntryOverride> =
  resourcesOverridesDocument.def(
    'ResourceEntryOverride',
    ts.object(
      {
        column: ts.object(columnProperties, { additionalProperties: false }),
        projection: ts.object(projectionProperties, { additionalProperties: false }),
        rollup: ts.object(rollupProperties, { additionalProperties: false }),
        inline_view: ts.object(inlineViewProperties, { additionalProperties: false }),
        table: ts.object(tableProperties, { additionalProperties: false }),
        use: resourceUseSchema,
        enabled: enabledSchema,
      },
      {
        additionalProperties: false,
        minProperties: 1,
        ...atMostOneOf([...RESOURCE_ENTRY_KINDS, 'use']),
      },
    ),
  );

// Annotated rather than ts.exact, as for the entries map of the base file.
export const resourcesFileDefinitionOverrideSchema: Definition<ResourcesFileDefinitionOverride> =
  resourcesOverridesDocument.def(
    'ResourcesFileOverride',
    ts.object(
      {
        $schema: ts.string(),
        resources: ts.object(
          {},
          { additionalProperties: resourceEntryOverrideSchema, propertyNames: entryNamesSchema },
        ),
        templates: ts.lazy(() => resourceTemplatesDefinitionSchema),
      },
      { additionalProperties: false },
    ),
  );
