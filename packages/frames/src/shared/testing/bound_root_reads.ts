import { vi } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { QueryTemplate } from '@noemata/sql/query_template.ts';
import type { SlotTypes, TemplateValue } from '@noemata/sql/query_template_slot.ts';

/** Modules whose frames a build passes through on the way from the reader that asked for a bound root. */
const INTERNAL = new Set([
  'bound_root_reads.ts',
  'query_template.ts',
  'query_invocation_node.ts',
  'query_node_base.ts',
  'native_form.ts',
  'substitute_slots.ts',
]);

/**
 * The module of the first frame in `stack` outside the template and node
 * internals: the reader whose read of an invocation built its bound root.
 */
function reader(stack: string): string | undefined {
  for (const line of stack.split('\n').slice(1)) {
    const file = /([^/\\(]+\.[cm]?[jt]s):\d+:\d+\)?$/.exec(line)?.[1];
    if (file !== undefined && !line.includes('node_modules') && !INTERNAL.has(file)) {
      return file;
    }
  }
  return undefined;
}

/**
 * The result of `run` and the number of bound trees it built
 * (`QueryTemplate.boundBody`), apart from builds that a module in `excused`
 * asked for.
 */
export function countBoundRootReads<T>(
  run: () => T,
  excused: readonly string[] = [],
): { result: T; rootReads: number } {
  const boundBody = QueryTemplate.prototype.boundBody;
  let rootReads = 0;
  const build = vi.spyOn(QueryTemplate.prototype, 'boundBody').mockImplementation(function (
    this: QueryTemplate<SlotTypes, TemplateValue>,
    body,
    args,
  ) {
    const module = reader(new Error().stack ?? '');
    if (module === undefined || !excused.includes(module)) {
      rootReads++;
    }
    return boundBody.call(this, body, args);
  });
  try {
    return { result: run(), rootReads };
  } finally {
    build.mockRestore();
  }
}

/** An expression template whose body is its slot, for a nested invocation that reads as its value. */
export const nameTemplate = q.template('expression', { name: 'expression' }, ({ name }) => name);

/**
 * A select template with a list slot among its items, an optional `where`,
 * and an expression slot read in its first item and its grouping.
 */
export const selectTemplate = q.template(
  'statement',
  {
    columns: { list: 'select_item' },
    where: { optional: 'expression' },
    value: 'expression',
  },
  ({ columns, where, value }, tq) =>
    tq.select({
      items: [tq.selectItem(tq.call('count', [value])), columns],
      from: tq.ident('t'),
      where,
      group_by: [value],
    }),
);
