import { combineLatest, map, of, switchMap, type Observable } from 'rxjs';
import { Table } from '@noemata/table/table.ts';
import type { BlockOptionItem } from '@noemata/frames-schema/blocks/nodes/blocks/option/option_schema.ts';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import type { CompileFn } from '../../../runtime/hooks/use_compiler.ts';
import type { ElementOptionItem } from './option_element.ts';

/**
 * The value an `options` expression yields: a list of items, or a table such as
 * an `@expr/query` result, whose `value`, `title`, and `icon` columns hold the
 * item fields. Other columns are ignored.
 */
export type OptionItemsSource = BlockOptionItem[] | Table;

/** Returns a table cell as text, or `undefined` for NULL and the empty string. */
function cellText(cell: unknown): string | undefined {
  return cell === null || cell === undefined || cell === '' ? undefined : String(cell);
}

/**
 * Returns one item per table row. A row without a `value` is skipped, because
 * the option block reads the empty string as no selection.
 */
function tableOptionItems(table: Table): ElementOptionItem[] {
  return table.toRecords().flatMap((row) => {
    const value = cellText(row.value);
    if (value === undefined) {
      return [];
    }
    const title = cellText(row.title);
    const icon = cellText(row.icon);
    return [
      {
        value,
        ...(title !== undefined && { title }),
        ...(icon !== undefined && { icon }),
      },
    ];
  });
}

/**
 * Resolves each listed item's `value`, `title`, and `icon` expressions in
 * `context`, and reads a table's items from its rows. An empty list or a table
 * without items resolves to an empty list.
 */
export function resolveOptionItems(
  compile: CompileFn,
  context: ReadableContext,
  source$: Observable<OptionItemsSource>,
): Observable<ElementOptionItem[]> {
  return source$.pipe(
    switchMap((source) => {
      if (source instanceof Table) {
        return of(tableOptionItems(source));
      }
      if (source.length === 0) {
        return of<ElementOptionItem[]>([]);
      }
      return combineLatest(
        source.map((item, idx) => {
          const key = `item:${idx.toString()}`;
          return combineLatest([
            compile(`${key}:value`, item.value, context),
            compile(`${key}:title`, item.title, context),
            compile(`${key}:icon`, item.icon, context),
          ]).pipe(
            map(([value, title, icon]): ElementOptionItem => ({
              value,
              ...(title !== undefined && { title }),
              ...(icon !== undefined && { icon }),
            })),
          );
        }),
      );
    }),
  );
}
