// TODO: These are ClickHouse skip-index types. Doris has bloom filter, inverted and ngram indexes, and DuckDB only ART indexes; name kinds by what they serve.
/**
 * A skip index kind: `bloom_filter` for equality and `IN` on high-cardinality
 * values, `text` for token search, `minmax` for ranges over values that follow
 * row order, and `set` for equality on values that cluster in row order.
 */
export type IndexKind = 'bloom_filter' | 'minmax' | 'set' | 'text';

// TODO: A stored generated column is a ClickHouse and Doris feature; DuckDB has only virtual ones, so its driver would refuse this kind.
/** A row expression with optional storage and skip-index settings. */
export interface ColumnResource {
  /** Row expression, such as `ResourceAttributes['k8s.pod.name']`. */
  expression: string;
  /** Stored column type in the driver's SQL. */
  type?: string;
  /** A skip index over the expression. */
  index?: IndexKind;
}

// TODO: A projection is ClickHouse vocabulary; a Doris synchronous materialized view with its own sort key serves the same purpose, and DuckDB has none.
/** Table projection sorted by `order_by`. */
export interface ProjectionResource {
  /** Row expressions the projection sorts by, such as `ServiceName`. */
  order_by: string[];
  /** Row expressions the projection stores; ordinary table columns when absent. */
  columns?: string[];
}

/** The bucket width and retention of one variant of a rollup. */
export interface RollupVariant {
  /** The bucket width, as a duration such as `1m` or `1h`. */
  grain: string;
  /** Rollup retention, such as `400d`. The variant has no TTL without it. */
  retention?: string;
}

/**
 * A field name or a scalar definition in a rollup dimension or measure list.
 */
export type RollupField = string | { as: Record<string, string> };

/** Pre-aggregated rows per time bucket and dimension combination. */
export interface RollupResource {
  /** Physical columns, view row scalars, or row expressions defined under `as`. */
  dimensions: RollupField[];
  /** View measures, aggregate scalars, or aggregate expressions defined under `as`. */
  measures: RollupField[];
  /** A row condition over the view table, such as `IsEntrySpan`; the rollup keeps the rows it matches. */
  where?: string;
  /** The variants by key, such as `1m`. */
  variants: Record<string, RollupVariant>;
}

/** One variant of a rollup: the rollup a database installs. */
export interface RollupVariantResource extends RollupVariant {
  dimensions: RollupField[];
  measures: RollupField[];
  /** Row condition applied to the variant's rows. */
  where?: string;
  /** The declared name of the finer variant this variant reads, when it cascades. */
  finer?: string;
}

/**
 * A rollup variant with field names in its dimensions and measures.
 */
export interface NamedRollupVariant extends Omit<RollupVariantResource, 'dimensions' | 'measures'> {
  dimensions: string[];
  measures: string[];
}

/** Database resource definition, as a resources file entry declares it. */
export type ResourceDefinition =
  { column: ColumnResource } | { projection: ProjectionResource } | { rollup: RollupResource };

/** A resource as the database installs it: a rollup is one variant. */
export type DeclaredResourceDefinition =
  | { column: ColumnResource }
  | { projection: ProjectionResource }
  | { rollup: RollupVariantResource };

/** The variant key of a {@link ResourceDefinition}. */
export type ResourceKind = 'column' | 'projection' | 'rollup';

/** Resource entry associated with a view table. */
export interface DeclaredResource {
  /** Declaring entry name, with `/<variant key>` for a rollup variant. */
  name: string;
  /** The view table, as `<host>#<alias>`. */
  table: string;
  /** Whether publication waits for resource mutations and backfill. */
  async: boolean;
  /** The frame whose resources file declares the entry; `table` names an alias in its view. */
  frameId: string;
  resource: DeclaredResourceDefinition;
}
