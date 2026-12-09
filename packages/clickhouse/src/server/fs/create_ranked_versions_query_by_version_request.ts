import castArray from 'lodash-es/castArray.js';
import uniq from 'lodash-es/uniq.js';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';
import { batchQueryParameters } from '../client/query_parameter_batches.ts';
import type { ClickHouseFileStoreVersionRequest } from './version_request.ts';
import { createVersionRequestKey } from './version_request.ts';
import type { FileVersionRow } from './file_store_tables.ts';

/**
 * Builds one query per parameter batch. Each query returns the highest-priority
 * matching `versions FINAL` row for each non-null request. Duplicate requests
 * share a row. The `req_idx` output column indexes that query's `ordered` array
 * of request keys.
 *
 * Output columns:
 * { req_idx, path, namespace, version, hash, created_at, deletion }
 */

export interface RankedVersionsByVersionRequestRow extends FileVersionRow {
  req_idx: number;
}

export function createRankedVersionsQueryByVersionRequest({
  requests,
  tableName,
  database,
  areaFilter,
}: {
  requests: ReadonlyArray<ClickHouseFileStoreVersionRequest | null>;
  tableName: string;
  database: string;
  /** Returns the area hint for one query's paths. */
  areaFilter: (paths: readonly string[]) => QueryObject;
}): Array<{ query: QueryObject; ordered: string[] }> {
  const unique = new Map<string, ClickHouseFileStoreVersionRequest>();
  for (const req of requests) {
    if (req) {
      unique.set(createVersionRequestKey(req), req);
    }
  }
  return batchQueryParameters([...unique], ([, request]) => ({
    paths: request.path,
    namespaces: uniq(castArray(request.namespace ?? [])),
    versions: uniq(castArray(request.version ?? [])),
  })).map((batch) => {
    const area = areaFilter(batch.parameters.paths);
    return {
      query: {
        sql: rankedVersionsSQL(area.sql),
        parameters: {
          // A subset of `paths`, so it stays within the same size budget.
          distinct_paths: uniq(batch.parameters.paths),
          ...batch.parameters,
          versions_table_name: tableName,
          database,
          ...area.parameters,
        },
      },
      ordered: batch.items.map(([key]) => key),
    };
  });
}

function rankedVersionsSQL(areaSQL: string): string {
  return `
        -- Per-request ranked versions.
        -- For each request, return the highest-priority matching version row.
        -- Priority is determined by the request's namespace filter array
        -- (earlier entries outrank later ones); ties within an equal-priority
        -- namespace match are unordered.
        SELECT
          r.idx AS req_idx,
          fv.path AS path,
          fv.namespace AS namespace,
          fv.version AS version,
          fv.hash AS hash,
          fv.created_at AS created_at,
          fv.deletion AS deletion
        FROM (
          -- Filtered versions: only paths we care about.
          -- FINAL collapses ReplacingMergeTree duplicates and drops hard-deleted
          -- rows (_deleted=1). Area hints prune granules while path predicates
          -- preserve exact matching.
          -- Streamed (left side of JOIN); ClickHouse hashes the smaller right side.
          SELECT path, namespace, version, hash, created_at, deletion
          FROM {database:Identifier}.{versions_table_name:Identifier} FINAL
          WHERE path IN ({distinct_paths:Array(String)}) AND (${areaSQL})
        ) fv
        INNER JOIN (
          -- Requests table: parallel parameter arrays unfolded by arrayJoin into
          -- one row per unique request. Each request has its own namespace and
          -- version filter arrays; empty array means "no filter on that axis".
          SELECT
            idx,
            {paths:Array(String)}[idx + 1] AS req_path,
            {namespaces:Array(Array(String))}[idx + 1] AS req_namespaces,
            {versions:Array(Array(String))}[idx + 1] AS req_versions
          FROM (SELECT arrayJoin(range(length({paths:Array(String)}))) AS idx)
        ) r
          -- Equi-join on path narrows fast; namespace/version are post-filters.
          -- Empty filter array means "match anything".
          ON fv.path = r.req_path
          AND (empty(r.req_namespaces) OR has(r.req_namespaces, fv.namespace))
          AND (empty(r.req_versions) OR has(r.req_versions, fv.version))
        -- Rank by namespace position in the request's filter array. indexOf
        -- returns 1-based position; lower = higher priority. When the namespace
        -- filter is empty, all rows tie at 0 (undefined order, per spec).
        ORDER BY
          CASE
            WHEN empty(r.req_namespaces) THEN 0
            ELSE indexOf(r.req_namespaces, fv.namespace)
          END ASC
        LIMIT 1 BY r.idx
      `;
}
