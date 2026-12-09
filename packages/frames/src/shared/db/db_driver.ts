import type { DeploymentSettings } from '@noemata/cwd/deployment/settings';
import type { DBServerSummary } from '@noemata/telemetry';
import type { DBWork } from '@noemata/std/db_work.ts';
import type {
  QueryFragment,
  QueryFragmentObject,
  RenderedFragment,
} from '@noemata/sql/query_fragment.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type {
  QueryExpressionNode,
  QueryNode,
  QueryRenderOptions,
  RenderedQuery,
} from '@noemata/sql/query_node.ts';
import type { SQLDialect } from '@noemata/sql/sql_dialect.ts';
import type { Table } from '@noemata/table/table.ts';
import type { TransportProvenance } from '@noemata/table/table_source.ts';
import type { ParameterizedViewRelationNode } from '../view/model/parameterized_view_node.ts';
import type { ViewDialect } from '../view/measure/view_dialect.ts';
import type { DBEngine } from './db_engine.ts';
import type { DBViewLookups } from './db_view_metadata.ts';
import type { QueryExecutionOptions } from './query_options.ts';
import type { QueryTextCompletionProvider } from './query_text_completion.ts';
import type { DBResourceDriver } from './resources/resource_driver.ts';

/** What one database owns beneath a {@link DBEngine}: everything `createDBEngine` does not. */
export interface DBDriver {
  readonly dialect: SQLDialect;
  /** The dialect the driver speaks: it parses authored SQL into the IR and prints the IR back. */
  readonly queryDialect: QueryDialect;
  /** Pure resolution of typed options and passthrough settings before either executor runs. */
  resolveQueryOptions(options: QueryExecutionOptions): ResolvedQueryOptions;
  /**
   * Database settings used for measured renders to disable result and
   * condition caches, allowing query telemetry to report scanned rows and bytes.
   */
  readonly measurementSettings: Readonly<Record<string, string | number | boolean>>;
  /** The database name statements run in, for the `db.namespace` span attribute; `undefined` when the connection sets none. */
  readonly namespace: string | undefined;
  /** Deployment name from `deployment.name`, bound as `_deployment_name` in each compiled view. */
  readonly deployment: string;
  /**
   * Returns the cluster name bound as `_cluster_name` in a view. When
   * `settings` is `null`, the view's files have no settings file and the name
   * comes from the connection's `db.clickhouse.cluster`.
   */
  clusterName(settings: DeploymentSettings | null): string;
  render(node: QueryNode, options?: QueryRenderOptions): RenderedQuery;
  /**
   * A statement in the two forms an execution needs: `executable` is what
   * the database runs (the placeholders the database binds unevenly inlined,
   * the rest left as its parameters), `readable` the statement with every
   * value substituted, for capture on a span, built when it is read. A
   * rendered statement's recorded placeholders spare a scan of its text.
   */
  bind(statement: QueryFragment | RenderedFragment): {
    executable: QueryFragmentObject;
    readonly readable: string;
  };
  /** Send an executable statement, as rows or as an Arrow {@link Table} with `data` attached. */
  send<TRow>(
    statement: QueryFragmentObject,
    options: DBSendOptions & { format: 'json' },
  ): Promise<TRow[]>;
  send(
    statement: QueryFragmentObject,
    options: DBSendOptions & { format: 'arrow' },
  ): Promise<Table>;
  /** The counters the database reported for a result, read off its transport provenance. */
  resultSummary(transport: TransportProvenance): DBServerSummary | undefined;
  /** Operations for discovering and installing database resources. */
  readonly resources: DBResourceDriver;
  /**
   * The dialect a frame store resolves its views for: {@link queryDialect}
   * and the lowering of view measures to the scalar expressions that read
   * them.
   */
  readonly viewDialect: ViewDialect;
  /** How the database spells the lookups behind a view's metadata. */
  readonly lookups: DBLookupDialect;
}

/**
 * What the metadata lookups (`createViewMetadata`) need from one database:
 * catalog reads, statements and expressions in its SQL, its missing-table error, and
 * its structural completion. The orchestration around them is shared.
 */
export interface DBLookupDialect {
  /** Projects cumulative samples with their identity, epoch, timestamp, values, and histogram bounds. */
  cumulativeSamples(
    alias: string,
    table: ParameterizedViewRelationNode,
  ): {
    measure: string;
    samples: QueryNode;
    cumulative: boolean;
    nonNullable: boolean;
    monotonic: boolean;
  }[];
  /** Counts cumulative decreases and conflicting samples in the projected series rows. */
  cumulativeCheck(samples: QueryFragmentObject): QueryFragmentObject;
  /** A statement whose rows are `{ name, type }`, one per result column of `statement`. */
  describe(statement: QueryFragmentObject): QueryFragmentObject;
  /** Reads physical column names for a batch of tables, including alias and materialized columns. */
  tableColumns(
    tables: readonly string[],
    query: DBQuery,
    signal: AbortSignal,
  ): Promise<ReadonlyMap<string, ReadonlySet<string>>>;
  /** `column` read as text, whatever its type. */
  text(column: QueryExpressionNode): QueryExpressionNode;
  /** Whether `text` matches `value` case-insensitively: from its start, or anywhere in it. */
  matches(
    text: QueryExpressionNode,
    value: QueryExpressionNode,
    mode: 'prefix' | 'substring',
  ): QueryExpressionNode;
  /** Whether `error` reports a statement's table as absent, so a fan-out skips that table. */
  isTableNotFound(error: unknown): boolean;
  /**
   * The structural completion over `lookups`: the classifier for the
   * database's SQL and the suggestion catalogs, read through `engine` where
   * the database holds them.
   */
  completion(engine: DBEngine, lookups: DBViewLookups): QueryTextCompletionProvider;
}

/** The engine's `query`, handed to a driver lookup that runs through it. */
export type DBQuery = DBEngine['query'];

export interface DBSendOptions {
  format: 'json' | 'arrow';
  work: DBWork;
  /** The statement's lifetime. The engine's cache owns it: it aborts once the last caller sharing the statement has left. */
  signal: AbortSignal;
  /** Effective dialect settings, including defaults and translated typed options. */
  settings: Record<string, unknown>;
  /** Inline tables to attach, by the name the statement reads them as; Arrow only. */
  data: Map<string, Table> | undefined;
  /** The statement as authored, before binding, for the result's `Table.source`. */
  text: string;
  /** Called with the response body size when the driver reads one. */
  onBytes?: (bytes: number) => void;
  /** Called with the request body size when the driver knows it before sending (external-table uploads). */
  onRequestBytes?: (bytes: number) => void;
}

/** Driver-resolved behavior for the remote request and its local equivalent. */
export interface ResolvedQueryOptions {
  settings: Record<string, unknown>;
  /** Undefined when the local executor cannot honor the statement's options. */
  inMemoryDialect: QueryDialect | undefined;
}
