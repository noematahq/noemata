import castArray from 'lodash-es/castArray.js';
import { map } from 'rxjs';
import { isIterable } from '@noemata/std/is_iterable.ts';
import { Table } from '@noemata/table/table.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BlockContext } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_schema.ts';
import type {
  ForeachIteration,
  ForeachKey,
  ForeachOutput,
} from '@noemata/frames-schema/blocks/nodes/blocks/foreach/foreach_schema.ts';
import { resolveAs } from '@noemata/frames-schema/blocks/nodes/blocks/with_as.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useRowScopes } from '../../../runtime/hooks/use_row_scopes.ts';
import { toDataTableExpression } from '../../expressions/data_table/data_table_compiler.ts';
import { classifyFrom } from '../../expressions/data_table/from_source.ts';
import { DuplicateForeachKeyError, MissingForeachKeyError } from './foreach_errors.ts';

/** The bindings when `as` is absent: each output under its own name. */
const DEFAULT_AS: ForeachOutput[] = ['row', 'index'];

/** The items of a `@block/foreach`, in row order. */
export interface ForeachContexts {
  /** One `@block/context` per row, binding the row and its index around the template. */
  contexts: BlockContext[];
  /** Each item's child key, when the iteration has a `key`. */
  childKeys: string[] | null;
}

/**
 * One `@block/context` per row of `from`, each binding the row and its index
 * around `template`, using the context keys in `as`.
 *
 * An expression or inline data is compiled as written, so an array keeps its
 * elements; a table name or a query is read as a table. Each context binds its
 * values from a row scope keyed by the `key` field's value, or by the row's
 * index when `key` is absent. A row keeps its item's block state while its key
 * remains. A new key creates an item, and a removed key disposes its item.
 */
export function useForeachContexts(
  { from, as, key }: ForeachIteration & ForeachKey,
  template: Block,
): ForeachContexts {
  const items$ = useMemo(() => {
    const compilationContext = useReadableContext();
    const compiler = useCompiler();
    const source = classifyFrom(from);
    const expression =
      source.kind === 'expression'
        ? source.expression
        : source.kind === 'data'
          ? source.value
          : toDataTableExpression(from);

    return compiler(expression, compilationContext).pipe(map(toItems), abortableShareReplay());
  }, [from]);

  const keys = useMemo(() => resolveAs(as ?? DEFAULT_AS, 'row'), [as]);
  const items = useAsyncValue(useObservable(items$));
  const rows = useMemo(() => {
    const rowKey = keys.get('row');
    const indexKey = keys.get('index');
    return items.map((value, index) => ({
      ...(rowKey !== undefined && { [rowKey]: value }),
      ...(indexKey !== undefined && { [indexKey]: index }),
    }));
  }, [items, keys]);
  const childKeys = useMemo(
    () => (key === undefined ? null : toChildKeys(items, key)),
    [items, key],
  );
  const scopes = useRowScopes(rows, childKeys).scopes;

  const contexts = useMemo(
    () =>
      scopes.map((scope): BlockContext => ({
        '@block/context': { extend: scope.extend, block: template },
      })),
    [scopes, template],
  );
  return useMemo(() => ({ contexts, childKeys }), [contexts, childKeys]);
}

/**
 * The child key of each item: its value in the `key` field, encoded so that it
 * is one segment of a child path and never reads as an array index.
 */
function toChildKeys(items: readonly unknown[], key: string): string[] {
  const seen = new Set<string>();
  return items.map((item, index) => {
    const value = (item as Record<string, unknown> | null | undefined)?.[key];
    if (value === null || value === undefined) {
      throw new MissingForeachKeyError(key, index);
    }
    const text = String(value);
    if (seen.has(text)) {
      throw new DuplicateForeachKeyError(key, text);
    }
    seen.add(text);
    return `=${encodeURIComponent(text)}`;
  });
}

/** The items of a compiled `from`: a table's records, an iterable's elements, or one value. */
function toItems(value: unknown): unknown[] {
  if (value instanceof Table) {
    return value.toRecords();
  }
  return isIterable(value) ? Array.from(value) : castArray(value ?? []);
}
