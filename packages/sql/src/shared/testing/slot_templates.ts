import { q } from '../query_node.ts';

/** `abs(value)`: the template the other templates nest. */
export const absoluteTemplate = q.template({ value: 'expression' }, ({ value }, tq) =>
  tq.call('abs', [value]),
);

/**
 * `CASE WHEN abs(value) = 1 THEN f(value, args…) ELSE fallback END`: an
 * expression with a nested invocation, a list slot, and an optional slot.
 */
export const slotExpressionTemplate = q.template(
  { args: { list: 'expression' }, fallback: { optional: 'expression' }, value: 'expression' },
  ({ args, fallback, value }, tq) =>
    tq.case({
      branches: [
        {
          when: tq.binary(absoluteTemplate.nest({ value }), { equal: {} }, tq.number(1)),
          then: tq.call('f', [value, args]),
        },
      ],
      else: fallback,
    }),
);

/**
 * `SELECT abs(value), columns… FROM source WHERE where`: a select with a
 * nested invocation, a list slot, and an optional slot.
 */
export const slotSelectTemplate = q.template(
  'statement',
  {
    columns: { list: 'select_item' },
    where: { optional: 'expression' },
    value: 'expression',
    source: 'relation',
  },
  ({ columns, where, value, source }, tq) =>
    tq.select({
      items: [tq.selectItem(absoluteTemplate.nest({ value })), columns],
      from: source,
      where,
    }),
);
