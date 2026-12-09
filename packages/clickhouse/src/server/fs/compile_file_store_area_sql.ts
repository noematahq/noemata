import type { FileStoreArea } from '@noemata/cwd/file_store/areas';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';
import { compilePathFilterSql } from './compile_path_filter_sql.ts';

/** First-match area classification; an empty value represents an unclassified path. */
export function compileFileStoreAreaSQL(areas: readonly FileStoreArea[]): QueryObject {
  const parameters: Record<string, unknown> = {};
  const terms = areas.map((area, index) => {
    const predicate = compilePathFilterSql({
      patterns: [area.pattern],
      parameterPrefix: `area${index}_`,
    });
    Object.assign(parameters, predicate?.parameters, { [`area${index}_id`]: area.id });
    return `(${predicate?.sql ?? '1'}), {area${index}_id:String}`;
  });
  return { sql: terms.length ? `multiIf(${terms.join(', ')}, '')` : "''", parameters };
}
