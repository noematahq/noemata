import { escapePointerSegment } from '@noemata/cwd/json';
import { MEASURE_SQL_FIELDS } from '@noemata/frames-schema/view/measure/measure_node.ts';
import type {
  ViewDefinition,
  ViewTableDefinition,
} from '@noemata/frames-schema/view/view_definition.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import type { DocumentIssue } from './frame_store_errors.ts';

/** Doc section covering view scalars and measures. */
const MEASURES_DOC = '@frames/@noemata/docs/frames/measures.md';

/**
 * Returns issues for expression scalars and measure SQL fields in table and
 * import `with` maps that read placeholders such as `{threshold_ms:Float64}`.
 * `dialect` determines which placeholders appear in each SQL field.
 */
export function validateViewScalarPlaceholders(
  view: ViewDefinition,
  dialect: QueryDialect,
): DocumentIssue[] {
  const issues: DocumentIssue[] = [];
  const check = (withPointer: string, scalars: Readonly<Record<string, unknown>> | undefined) => {
    for (const [name, entry] of Object.entries(scalars ?? {})) {
      const pointer = `${withPointer}/${escapePointerSegment(name)}`;
      for (const [suffix, text] of scalarSQL(entry)) {
        const placeholders = q.uncached.syntax.expression(text).freePlaceholders(dialect);
        if (placeholders.length === 0) {
          continue;
        }
        const names = placeholders.map((placeholder) => `{${placeholder.name}}`).join(', ');
        issues.push({
          kind: 'view_scalar_placeholder',
          pointer: `${pointer}${suffix}`,
          message:
            `Scalar "${name}" reads ${names}. A view scalar cannot read a placeholder, because ` +
            `only the queries that supply its value can read the scalar. Write the value as a ` +
            `literal, or declare the scalar in a \`.overrides.json\` overlay with the value ` +
            `for this deployment. See ${MEASURES_DOC}.`,
        });
      }
    }
  };
  for (const [alias, table] of Object.entries(view.tables)) {
    const { pointer, scalars } = tableScalars(table);
    check(`/view/tables/${escapePointerSegment(alias)}${pointer}/with`, scalars);
  }
  for (const [ref, imported] of Object.entries(view.imports ?? {})) {
    check(`/view/imports/${escapePointerSegment(ref)}/with`, imported.with);
  }
  return issues;
}

/** The pointer below the table's alias to the body that holds `with`, and that `with`. */
function tableScalars(table: ViewTableDefinition): {
  pointer: string;
  scalars: Readonly<Record<string, unknown>> | undefined;
} {
  if ('parameterized_table' in table) {
    const entry = table.parameterized_table;
    return 'table' in entry
      ? { pointer: '/parameterized_table/table', scalars: entry.table.with }
      : { pointer: '/parameterized_table/timeseries', scalars: entry.timeseries.with };
  }
  return 'table' in table
    ? { pointer: '/table', scalars: table.table.with }
    : { pointer: '/timeseries', scalars: table.timeseries.with };
}

/**
 * The SQL texts of one `with` entry, each with its pointer below the entry:
 * the entry itself when it is SQL text, its `value.expression`, or each SQL
 * field of a measure. Literals, identifiers, and arrays hold no SQL.
 */
function scalarSQL(entry: unknown): [suffix: string, text: string][] {
  if (typeof entry === 'string') {
    return [['', entry]];
  }
  if (!isPlainObject(entry)) {
    return [];
  }
  const { value } = entry;
  if (isPlainObject(value)) {
    return typeof value['expression'] === 'string'
      ? [['/value/expression', value['expression']]]
      : [];
  }
  const texts: [string, string][] = [];
  for (const [kind, body] of Object.entries(entry)) {
    if (!isPlainObject(body)) {
      continue;
    }
    for (const field of MEASURE_SQL_FIELDS) {
      const text = body[field];
      if (typeof text === 'string') {
        texts.push([`/${escapePointerSegment(kind)}/${field}`, text]);
      }
    }
  }
  return texts;
}
