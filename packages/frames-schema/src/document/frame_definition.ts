import { queryColumnIdentifierTextSchema } from '@noemata/sql/query_fragment.ts';
import type { QueryWhereExpression } from '@noemata/sql/structured_query.ts';
import { queryWhereExpressionSchema } from '@noemata/sql/structured_query.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { ts } from '@noemata/tinyschema';
import { framesDocument } from '../schema_documents.ts';
import { viewDefinitionSchema, type ViewDefinition } from '../view/view_definition.ts';
import { frameSettingsSchema, type FrameSettings } from './frame_settings.ts';
import { provenanceSchema, type Provenance } from './provenance.ts';

/** Maps each route-param name to its view scalar or column name. */
export type FrameScopeParamColumns = Record<string, string>;

/** A route-param name or a map from param names to view column names. */
export type FrameScopeParam = string | FrameScopeParamColumns;

/** Route params and the filter applied to views on this route and its descendants. */
export interface FrameScope {
  /** Param declarations for this frame's `{Name}` path segments. */
  params?: FrameScopeParam[] | FrameScopeParamColumns;
  /** Filter applied to auto-scoped tables on this route and its descendants. */
  where?: QueryWhereExpression;
  /**
   * Whether this frame applies the scope of the frames above it. `false` drops
   * their param comparisons and `where` for this frame and its descendants; the
   * param values stay bound as placeholders. Defaults to `true`.
   */
  inherit?: boolean;
}

/** A route param name and the view column used to filter it. */
export interface FrameParam {
  name: string;
  column: string;
}

/**
 * Whether `params` has the shape of `scope.params`: a list of names and
 * name-to-column maps, or one such map.
 */
export function isFrameScopeParams(params: unknown): boolean {
  const isColumns = (value: unknown): boolean =>
    isPlainObject(value) && Object.values(value).every((column) => typeof column === 'string');
  return Array.isArray(params)
    ? params.every((entry) => typeof entry === 'string' || isColumns(entry))
    : isColumns(params);
}

/** Returns the route params declared by `definition`, in declaration order. */
export function frameParams(definition: FrameDefinition): FrameParam[] {
  const params = definition.scope?.params;
  if (params === undefined) {
    return [];
  }
  return (Array.isArray(params) ? params : [params]).flatMap((entry) =>
    typeof entry === 'string'
      ? [{ name: entry, column: entry }]
      : Object.entries(entry).map(([name, column]) => ({ name, column })),
  );
}

/**
 * Returns the JSON pointer to param `name` in `definition`. List entries use
 * `/scope/params/<index>`. Map entries use `/scope/params/<name>`, or
 * `/scope/params/<index>/<name>` when the map is inside a list. Returns
 * `/scope/params` when the param is undeclared.
 */
export function frameParamPointer(definition: FrameDefinition, name: string): string {
  const params = definition.scope?.params;
  if (params === undefined) {
    return '/scope/params';
  }
  if (!Array.isArray(params)) {
    return name in params ? `/scope/params/${name}` : '/scope/params';
  }
  const index = params.findIndex((entry) =>
    typeof entry === 'string' ? entry === name : name in entry,
  );
  if (index === -1) {
    return '/scope/params';
  }
  return typeof params[index] === 'string'
    ? `/scope/params/${index}`
    : `/scope/params/${index}/${name}`;
}

/**
 * A Frame is the top-level document format: an addressable data view. It carries
 * no display metadata of its own — what renders at its route is a `*.page.json`
 * at the same id (see `PageDefinition`), and that page's title names the route.
 * A frame with no page beside it exists to be embedded or borrowed, and is not
 * listed in frame search.
 */
export interface FrameDefinition {
  /**
   * Relative path to the generated JSON Schema for frame documents (written to
   * `.data/schemas/frame.json` in the project). Lets editors validate and
   * autocomplete `*.frame.json`. Written into installed integration frames by
   * the CLI; optional on hand-authored frames.
   */
  $schema?: string;
  /** The integration whose pack installed the file. A file without the field was written by a user. */
  provenance?: Provenance;
  /** Route params and filters for this frame. */
  scope?: FrameScope;
  /**
   * How this route renders — today just the default time window. Inherited down
   * the route chain (nearest-wins per key), so a pack root can set it once for
   * everything beneath it. See {@link FrameSettings}.
   */
  settings?: FrameSettings;
  view: ViewDefinition;
}

const frameScopeParamColumnsSchema = ts.exact<FrameScopeParamColumns>()(
  framesDocument.def(
    'FrameScopeParamColumns',
    ts.object(
      {},
      {
        additionalProperties: ts.allOf([
          queryColumnIdentifierTextSchema,
          ts.string({ minLength: 1 }),
        ]),
        minProperties: 1,
      },
    ),
  ),
);

const frameScopeSchema = ts.exact<FrameScope>()(
  framesDocument.def(
    'FrameScope',
    ts.object(
      {
        params: ts.oneOf([
          ts.array(ts.oneOf([ts.string({ minLength: 1 }), frameScopeParamColumnsSchema])),
          frameScopeParamColumnsSchema,
        ]),
        where: queryWhereExpressionSchema,
        inherit: ts.boolean(),
      },
      { additionalProperties: false },
    ),
  ),
);

/** JSON Schema for a Frame definition document. */
export const frameDefinitionSchema = ts.exact<FrameDefinition>()(
  framesDocument.def(
    'FrameDefinition',
    ts.object(
      {
        $schema: ts.string(),
        provenance: provenanceSchema,
        settings: frameSettingsSchema,
        view: viewDefinitionSchema,
        scope: frameScopeSchema,
      },
      { required: ['view'], additionalProperties: false },
    ),
  ),
);
