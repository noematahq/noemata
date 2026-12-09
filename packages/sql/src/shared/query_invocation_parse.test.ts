import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryInvocationNode } from './query_invocation_node.ts';
import { q, type QuerySyntaxNode } from './query_node.ts';
import { QueryTemplate } from './query_template.ts';
import { derivedDialect, structuralDialect } from './compile/test_dialect.ts';

/** Test dialect that reads every text as the name it spells. */
const naming = derivedDialect(structuralDialect, {
  readSyntax: (syntax) => ({ node: q.uncached.ident(syntax.text) }),
  parseSyntax: (leaf: QuerySyntaxNode) => q.uncached.ident(leaf.text),
});

const BODY_TEXT = q.cached.syntax.expression('invocation_parse_body');

/** A select of a text item and a slot value, limited to a row count slot. */
const SELECT_TEXT = q.template(
  'statement',
  { value: 'expression', count: 'number' },
  ({ value, count }, tq) =>
    tq.select({
      items: [tq.selectItem(BODY_TEXT), tq.selectItem(value)],
      from: tq.ident('t'),
      fetch: { count },
    }),
);

describe('invocation parse', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses each argument where its slot sits, without building the bound tree', () => {
    const template = q.template(
      'statement',
      { value: 'expression', count: 'number' },
      ({ value, count }, tq) =>
        tq.select({ items: [tq.selectItem(value)], from: tq.ident('t'), fetch: { count } }),
    );
    const value = q.uncached.syntax.expression('a + 1');
    const count = q.uncached.number(5);
    const invocation = template.bind({ value, count });
    const bound = vi.spyOn(QueryTemplate.prototype, 'boundBody');
    const parsed = invocation.parseStatement(structuralDialect.context);
    if (!QueryInvocationNode.is(parsed) || !QueryInvocationNode.is(invocation)) {
      throw new Error('Expected an invocation');
    }
    expect({
      builtBoundTree: bound.mock.calls.length > 0,
      samePrepared: parsed.prepared === invocation.prepared,
      valueParsed:
        (parsed.arguments[0] as typeof value).structuralKey ===
        value.parse(structuralDialect.context).structuralKey,
      countUnparsed: parsed.arguments[1] === count,
      again:
        invocation.parseStatement(structuralDialect.context).structuralKey === parsed.structuralKey,
    }).toEqual({
      builtBoundTree: false,
      samePrepared: true,
      valueParsed: true,
      countUnparsed: true,
      again: true,
    });
  });

  it('parses the prepared body and each argument value in place, which every invocation shares', () => {
    const value = q.uncached.binary(
      q.uncached.syntax.expression('a'),
      { add: {} },
      q.uncached.number(1),
    );
    const parse = (count: number): QueryInvocationNode => {
      const parsed = SELECT_TEXT.bind({ value, count: q.uncached.number(count) }).parseStatement(
        naming.context,
      );
      if (!QueryInvocationNode.is(parsed)) {
        throw new Error('Expected an invocation');
      }
      return parsed;
    };
    const [first, second] = [parse(5), parse(6)];
    const unparsed = SELECT_TEXT.bind({ value, count: q.uncached.number(5) });
    if (!QueryInvocationNode.is(unparsed)) {
      throw new Error('Expected an invocation');
    }
    expect({
      bodyKept: first.prepared === unparsed.prepared,
      bodyShared: first.prepared === second.prepared,
      valueShared: first.arguments[0] === second.arguments[0],
      valueReduced:
        (first.arguments[0] as typeof value).structuralKey ===
        q.uncached.binary(q.uncached.ident('a'), { add: {} }, q.uncached.number(1)).structuralKey,
    }).toEqual({ bodyKept: true, bodyShared: true, valueShared: true, valueReduced: true });
  });
});
