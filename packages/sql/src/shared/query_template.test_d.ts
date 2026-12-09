import { expectTypeOf, test } from 'vitest';
import {
  q,
  type QueryExpressionNode,
  type QueryQueryExpressionNode,
  type QueryNode,
  type QuerySyntaxNode,
} from './query_node.ts';
import type { QuerySlotNode } from './query_slot_node.ts';

test('bindings enforce names and node kinds', () => {
  const template = q.template(
    { column: 'identifier', value: ['literal', 'param'] },
    ({ column, value }, tq) => tq.binary(column, { equal: {} }, value),
  );
  const bound = template.bind({ column: q.uncached.ident('n'), value: q.uncached.number(1) });
  expectTypeOf<typeof bound>().toEqualTypeOf<QueryExpressionNode>();
  // @ts-expect-error Every slot is required.
  template.bind({ column: q.uncached.ident('n') });
  // @ts-expect-error This slot accepts literals and parameters.
  template.bind({ column: q.uncached.ident('n'), value: q.uncached.ident('value') });
  const extra = {
    column: q.uncached.ident('n'),
    value: q.uncached.number(1),
    extra: q.uncached.null(),
  };
  // @ts-expect-error Extra names are rejected through variables too.
  template.bind(extra);
});

test('regular nodes cannot contain slots or open compositions', () => {
  expectTypeOf<QuerySlotNode<QueryExpressionNode>>().toExtend<QueryNode>();
  expectTypeOf<QuerySlotNode<QueryExpressionNode>>().not.toExtend<QueryExpressionNode>();
  const child = q.template({ value: 'number' }, ({ value }, tq) => tq.call('abs', [value]));
  q.template({ value: 'number' }, ({ value }, tq) => {
    // @ts-expect-error Ordinary constructors accept only bound nodes.
    q.uncached.call('abs', [value]);
    // @ts-expect-error Invocation requires closed arguments.
    child.bind({ value });
    return tq.call('plus', [child.compose({ value }), q.uncached.number(1)]);
  });
});

test('composition preserves slot kinds and SQL positions', () => {
  const child = q.template({ source: 'identifier' }, ({ source }, tq) => tq.call('abs', [source]));
  q.template({ column: 'identifier' }, ({ column }) => child.compose({ source: column }));
  q.template({ value: 'literal' }, ({ value }) => {
    // @ts-expect-error Literals cannot fill identifier slots.
    return child.compose({ source: value });
  });
  // @ts-expect-error A function name is not an expression position.
  q.template({ value: 'literal' }, ({ value }, tq) => tq.call(value));
});

test('statements, relations and variable length lists retain their types', () => {
  const template = q.template(
    'statement',
    { source: 'relation', columns: { list: 'select_item' }, predicate: 'expression' },
    ({ source, columns, predicate }, tq) =>
      tq.select({ items: columns, from: source, where: predicate }),
  );
  const instance = template.prepare();
  const bound = instance.bind({
    source: q.uncached.ident('events'),
    columns: [q.uncached.selectStar()],
    predicate: q.uncached.bool(true),
  });
  expectTypeOf<typeof bound>().toEqualTypeOf<QueryQueryExpressionNode>();
  // @ts-expect-error A literal is not a relation.
  instance.bind({ source: q.uncached.number(1), columns: [], predicate: q.uncached.bool(true) });
  instance.bind({
    source: q.uncached.ident('events'),
    // @ts-expect-error A select list requires select items.
    columns: [q.uncached.number(1)],
    predicate: q.uncached.bool(true),
  });
  q.template('statement', { columns: { list: 'select_item' } }, ({ columns }, tq) =>
    tq.select({
      items: [],
      // @ts-expect-error A list cannot fill a predicate position.
      where: columns,
    }),
  );
});

test('literal refinements and dynamic names retain their constraints', () => {
  const template = q
    .template({ n: 'number', s: ['string', 'null'] }, ({ n, s }, tq) => tq.call('f', [n, s]))
    .prepare();
  template.bind({ n: q.uncached.number(1), s: q.uncached.null() });
  // @ts-expect-error A number slot cannot accept a string.
  template.bind({ n: q.uncached.string('1'), s: q.uncached.null() });
  // @ts-expect-error An unbound instance slot cannot be an execution value.
  template.bind({ n: template.slots.n, s: q.uncached.null() });
  const dynamic: Record<string, 'identifier'> = { source: 'identifier' };
  const definition = q.template(dynamic, (slots) => slots.source!);
  // @ts-expect-error Dynamic names still constrain node kinds.
  definition.bind({ source: q.uncached.number(1) });
});

test('normalizing helpers and native spellings require closed inputs', () => {
  q.template(
    { value: 'identifier', grouping: 'rollup', columns: { list: 'expression' } },
    ({ value, grouping, columns }, tq) => {
      // @ts-expect-error Native spelling describes a closed expression.
      tq.native(value, 'clickhouse');
      // @ts-expect-error Shorthand normalization needs concrete grouping elements.
      tq.rollup(columns);
      // @ts-expect-error A grouping slot must be supplied as a whole grouping element.
      tq.groupingSets([grouping]);
      return value;
    },
  );
});

test('template factories build no leaves of SQL text', () => {
  q.template({ value: 'expression' }, ({ value }, tq) => {
    // @ts-expect-error A template body takes a text leaf from a module constant or a slot.
    void tq.syntax;
    return value;
  });
});

test('context slots fill only level contexts and bind render contexts', () => {
  const template = q.template('statement', { window: 'context' }, ({ window }, tq) =>
    tq.select({ items: [tq.selectStar()], context: window }),
  );
  template.bind({ window: { timezone: 'UTC' } });
  template.bind({ window: undefined });
  // @ts-expect-error A context slot binds a render context, not syntax.
  template.bind({ window: q.uncached.ident('window') });
  q.template({ window: 'context' }, ({ window }, tq) =>
    // @ts-expect-error A context slot is not an expression.
    tq.call('f', [window]),
  );
  q.template('statement', { value: 'expression' }, ({ value }, tq) =>
    // @ts-expect-error Only a context slot fills a level context.
    tq.select({ items: [tq.selectStar()], context: value }),
  );
});
