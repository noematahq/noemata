import castArray from 'lodash-es/castArray.js';
import uniq from 'lodash-es/uniq.js';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';
import type {
  FileStoreDeletion,
  FileStoreNamespaceFilter,
  FileStoreVersionFilter,
} from '@noemata/cwd/file_store';

/**
 * SQL builder: picks the highest-priority matching version row per path
 * within a single namespace + version filter. Output columns: path,
 * namespace, version, hash, deletion.
 *
 * Used by `executeFind` (run directly) and `executeSearch` (wrapped as a
 * derived table before joining blobs for full-text matching).
 */
export function createRankedVersionsQueryByPath(args: {
  tableName: string;
  namespace: FileStoreNamespaceFilter;
  version: FileStoreVersionFilter;
  /** Max allowed deletion flag. `NOT_DELETED` → live only; `SOFT_DELETED` → live + soft. */
  maxDeletion: FileStoreDeletion;
  database: string;
  /** Predicate over `area`, or `null` when the query reads every area. */
  areaFilter: QueryObject | null;
  /**
   * Predicate over `path` (e.g. from `compilePathFilterSql`), or `null` when
   * the query reads every path. Its parameters must not collide with this
   * query's (`compilePathFilterSql` names them `pf*`).
   */
  pathFilter: QueryObject | null;
}): QueryObject {
  const parameters = {
    namespaces: uniq(castArray(args.namespace ?? [])),
    versions: uniq(castArray(args.version ?? [])),
    deletions: args.maxDeletion,
    versions_table_name: args.tableName,
    database: args.database,
    ...args.pathFilter?.parameters,
    ...args.areaFilter?.parameters,
  };

  const filters = [args.pathFilter, args.areaFilter]
    .filter((filter) => filter !== null)
    .map((filter) => `\n          AND (${filter.sql})`)
    .join('');

  const sql = `
      -- Per-path ranked versions within a single namespace + version filter.
      -- One row per path: the highest-priority namespace match.
      SELECT path, namespace, version, hash, deletion
      FROM (
        SELECT
          path, namespace, version, hash, deletion,
          CASE
            WHEN empty({namespaces:Array(String)}) THEN 0
            ELSE indexOf({namespaces:Array(String)}, namespace)
          END AS ns_rank
        FROM {database:Identifier}.{versions_table_name:Identifier} FINAL
        WHERE
          (empty({namespaces:Array(String)}) OR has({namespaces:Array(String)}, namespace))
          AND (empty({versions:Array(String)}) OR has({versions:Array(String)}, version))
          AND deletion <= {deletions:UInt8}${filters}
      )
      ORDER BY ns_rank ASC
      LIMIT 1 BY path
    `;

  return { sql, parameters };
}
