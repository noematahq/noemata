import { describe, expect, it } from 'vitest';
import { structuralKey } from './compile/with_entries.ts';
import { QueryMeasure } from './query_measure.ts';
import { q, queryNodeClass, type QueryExpressionNode, type QueryNode } from './query_node.ts';
import { invocationRoot } from './testing/invocation_root.ts';
import { QuerySyntax } from './query_syntax.ts';
import { valueKey, writeValueKeyString } from './query_node_key.ts';
import { QueryNodeText } from './query_node_text.ts';
import { QueryNodeKeyError } from './query_node_key_error.ts';
import { QueryNodeBase } from './query_node_base.ts';
import { TestObjectNode } from './testing/test_object_node.ts';

/** An object node keyed by its body. */
class Keyed<K extends string, U> extends TestObjectNode<K, U> {
  protected override keyContent(): unknown {
    return this.body;
  }
}

class Measure extends QueryMeasure {
  markInterned(mark: { value(value: unknown): void }): void {
    mark.value(this.operands);
  }

  readonly definition: unknown;
  readonly pointer: string;
  constructor(definition: unknown, pointer = '/m') {
    super();
    this.definition = definition;
    this.pointer = pointer;
  }
  get operands(): QueryExpressionNode[] {
    return [];
  }
}

/** Whether each pair of values has equal value keys, by the pair's name. */
function equalKeys(pairs: Record<string, readonly [unknown, unknown]>): Record<string, boolean> {
  return Object.fromEntries(
    Object.entries(pairs).map(([name, [left, right]]) => [
      name,
      valueKey(left) === valueKey(right),
    ]),
  );
}

describe('valueKey', () => {
  it('keys values equal as before where identity numbering did not decide', () => {
    const template = () =>
      q.template({ value: 'expression' }, ({ value }, tq) => tq.call('abs', [value]));
    const abs = template();
    const negate = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('negate', [value]),
    );
    const ab = q.template({ a: 'expression', b: 'expression' }, ({ a, b }, tq) =>
      tq.call('minus', [b, a]),
    );
    const ba = q.template({ b: 'expression', a: 'expression' }, ({ b, a }, tq) =>
      tq.call('minus', [a, b]),
    );
    const n = (value: number) => q.uncached.param('n', value, 'int64');
    const values = { a: q.uncached.number(1), b: q.uncached.number(2) };
    const nested = q.uncached.call('abs', [
      q.uncached.call('plus', [q.uncached.ident('a'), q.uncached.number(1)]),
    ]);
    expect(
      equalKeys({
        sameText: [q.cached.syntax.expression('a + 1'), q.cached.syntax.expression('a + 1')],
        otherText: [q.cached.syntax.expression('a + 1'), q.cached.syntax.expression('a + 2')],
        // A leaf's key leaves its position out, as the `raw` key it replaced did.
        otherPosition: [q.cached.syntax.statement('now()'), q.cached.syntax.expression('now()')],
        equalMeasure: [
          q.uncached.measure(new Measure({ rate: { of: 'Requests' } })),
          q.uncached.measure(new Measure({ rate: { of: 'Requests' } })),
        ],
        otherMeasure: [
          q.uncached.measure(new Measure({ rate: { of: 'Requests' } })),
          q.uncached.measure(new Measure({ rate: { of: 'Errors' } })),
        ],
        equalTree: [
          nested,
          q.uncached.call('abs', [
            q.uncached.call('plus', [q.uncached.ident('a'), q.uncached.number(1)]),
          ]),
        ],
        copy: [nested, new (queryNodeClass(nested.kind, nested.body))(nested.body)],
        otherChild: [
          nested,
          q.uncached.call('abs', [
            q.uncached.call('plus', [q.uncached.ident('a'), q.uncached.number(2)]),
          ]),
        ],
        rebound: [abs.bind({ value: n(1) }), abs.bind({ value: n(1) })],
        otherValue: [abs.bind({ value: n(1) }), abs.bind({ value: n(2) })],
        equalDefinition: [abs.bind({ value: n(1) }), template().bind({ value: n(1) })],
        otherDefinition: [abs.bind({ value: n(1) }), negate.bind({ value: n(1) })],
        invocationAndRoot: [abs.bind({ value: n(1) }), invocationRoot(abs.bind({ value: n(1) }))],
        swappedSlotNames: [ab.bind(values), ba.bind(values)],
        swappedRoots: [invocationRoot(ab.bind(values)), invocationRoot(ba.bind(values))],
        nativeDialect: [
          q.uncached.native(q.uncached.ident('a'), 'clickhouse'),
          q.uncached.native(q.uncached.ident('a'), 'duckdb'),
        ],
        undefinedAndMissing: [{ a: undefined }, {}],
        negativeZero: [-0, 0],
        bigintAndNumber: [1n, 1],
        maps: [new Map([['a', 1]]), new Map([['a', 1]])],
        otherMaps: [new Map([['a', 1]]), new Map([['a', 2]])],
        mapAndSet: [new Map(), new Set()],
        dates: [new Date(0), new Date(0)],
        dateAndNumber: [new Date(0), 0],
      }),
    ).toEqual({
      sameText: true,
      otherText: false,
      otherPosition: true,
      equalMeasure: true,
      otherMeasure: false,
      equalTree: true,
      copy: true,
      otherChild: false,
      rebound: true,
      otherValue: false,
      // Two templates with equal bodies own different slots, so their invocations key apart.
      equalDefinition: false,
      otherDefinition: false,
      invocationAndRoot: false,
      swappedSlotNames: false,
      swappedRoots: false,
      nativeDialect: false,
      undefinedAndMissing: false,
      negativeZero: false,
      bigintAndNumber: false,
      maps: true,
      otherMaps: false,
      mapAndSet: false,
      dates: true,
      dateAndNumber: false,
    });
  });

  it('keys object nodes and equal-content values by content instead of identity', () => {
    expect(
      equalKeys({
        objectNodes: [new Keyed('view', { name: 'logs' }), new Keyed('view', { name: 'logs' })],
        objectKinds: [new Keyed('view', { name: 'logs' }), new Keyed('table', { name: 'logs' })],
        objectContents: [new Keyed('view', { name: 'logs' }), new Keyed('view', { name: 'spans' })],
        authoredPointers: [
          q.uncached.authored(q.uncached.ident('a'), '/a'),
          q.uncached.authored(q.uncached.ident('a'), '/b'),
        ],
        measurePointers: [
          q.uncached.measure(new Measure({ rate: { of: 'Requests' } }, '/a')),
          q.uncached.measure(new Measure({ rate: { of: 'Requests' } }, '/b')),
        ],
      }),
    ).toEqual({
      objectNodes: true,
      objectKinds: false,
      objectContents: false,
      authoredPointers: false,
      measurePointers: false,
    });
  });

  it('keys a query node body as its JSON text, so values JSON writes alike key alike', () => {
    const p = (value: unknown) => q.uncached.param('p', value, 'json');
    expect(
      equalKeys({
        undefinedAndMissing: [
          q.uncached.param(undefined, 1, 'int64'),
          new (queryNodeClass('param', {}))({ value: 1, type: 'int64' }),
        ],
        negativeZero: [p(-0), p(0)],
        bigintAndText: [p(12n), p('12n')],
        dateAndText: [p(new Date(0)), p('1970-01-01T00:00:00.000Z')],
        nanAndNull: [p(Number.NaN), p(null)],
      }),
    ).toEqual({
      undefinedAndMissing: true,
      negativeZero: true,
      bigintAndText: true,
      dateAndText: true,
      nanAndNull: true,
    });
  });

  it('refuses values without a key', () => {
    const symbol = Symbol('s');
    class At {}
    const refusal = (value: unknown) => {
      try {
        valueKey(value);
        return undefined;
      } catch (error) {
        return QueryNodeKeyError.is(error) ? error.message : error;
      }
    };
    expect({
      symbol: refusal(symbol),
      fn: refusal([() => 1]),
      instance: refusal({ at: new At() }),
      instanceInBody: refusal(
        q.uncached.syntax.expression({ sql: '1', parameters: { at: new At() } }),
      ),
      symbolInBody: refusal(q.uncached.param('p', { at: symbol }, 'json')),
      mapInBody: refusal(q.uncached.param('p', new Map(), 'json')),
      objectInBody: refusal(q.uncached.param('p', new Keyed('view', {}), 'json')),
      parent: refusal(q.uncached.call('f', [q.uncached.param('p', new Map(), 'json')])),
      cacheNode: refusal(new TestObjectNode('cache', null)),
    }).toEqual({
      symbol: 'A key cannot hold a symbol.',
      fn: 'A key cannot hold a function.',
      instance: 'A key cannot hold an instance of At.',
      instanceInBody: 'A query node body holds an instance of At, which has no exact key.',
      symbolInBody: 'A query node body holds a symbol, which has no exact key.',
      mapInBody: 'A query node body holds an instance of Map, which has no exact key.',
      objectInBody:
        'A query node body holds an object node of kind "view", which has no exact key.',
      parent: 'A query node body holds an instance of Map, which has no exact key.',
      cacheNode: 'An object node of kind "cache" has no key.',
    });
  });
});

/** The own text of a node whose payload `write` writes from `value`. */
function ownText(write: (text: QueryNodeText, value: unknown) => void, value: unknown): string {
  class Writer extends QueryNodeBase<'writer', unknown> {
    someChild(): boolean {
      return false;
    }

    protected accept<R>(): R {
      throw new TypeError('A key writer node has no visitor handler.');
    }

    override writeKey(text: QueryNodeText): void {
      write(text, this.body);
    }
  }
  return new QueryNodeText((child) => child.exactKey).decode(new Writer('writer', value));
}

describe('writeValueKeyString', () => {
  it('writes the text that text.string writes for the value key', () => {
    const nullPrototype: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    nullPrototype['b'] = 1;
    nullPrototype['a'] = 'x';
    const values: Record<string, unknown> = {
      ascii: 'plain',
      quoted: 'say "hi" \\ there',
      control: 'line\nbreak\u0000',
      unicode: 'naïve ✓',
      surrogate: '\ud800 lone',
      numbers: [0, -0, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 12n],
      scalars: [true, false, null, undefined],
      object: { b: 1, 'a"q': [2, { c: undefined }] },
      nullPrototype,
      map: new Map<unknown, unknown>([
        ['k', 1],
        [2, 'v'],
      ]),
      set: new Set(['a', 'b"']),
      date: new Date(1_700_000_000_000),
      syntax: new QuerySyntax('expression', 'a = "x"', null),
      unicodeSyntax: new QuerySyntax('statement', 'raw ✓', null),
      measure: new Measure({ sum: 'x' }),
      node: q.uncached.call('f', [q.uncached.ident('a')]),
      object_node: new Keyed('box', { value: 'inner' }),
    };
    const mismatches = Object.entries(values)
      .filter(
        ([, value]) =>
          ownText(writeValueKeyString, value) !==
          ownText((text, keyed) => text.string(valueKey(keyed)), value),
      )
      .map(([name]) => name);
    expect(mismatches).toEqual([]);
  });

  it('refuses the values valueKey refuses', () => {
    const refusals = [Symbol('s'), () => 1, new (class Other {})()].map((value) => {
      try {
        ownText(writeValueKeyString, value);
        return 'written';
      } catch (error) {
        return QueryNodeKeyError.is(error) ? 'refused' : 'other';
      }
    });
    expect(refusals).toEqual(['refused', 'refused', 'refused']);
  });
});

/** A node of `node`'s kind and body that writes its key text with the default payload writer. */
class DefaultWriter extends QueryNodeBase<string, unknown> {
  someChild(): boolean {
    return false;
  }

  protected accept<R>(): R {
    throw new TypeError('A key writer node has no visitor handler.');
  }
}

describe('exactKey', () => {
  it('writes the same text in the direct writers as in the default payload writer', () => {
    const nodes = [
      q.uncached.ident('a'),
      q.uncached.ident(['db', 'tbl']),
      q.uncached.number('1.10'),
      q.uncached.string('say "hi" ✓'),
      q.uncached.bool(true),
      q.uncached.null(),
      q.uncached.binary(q.uncached.ident('a'), { greater_than_or_equal: {} }, q.uncached.number(1)),
      q.uncached.call('f', []),
      q.uncached.call(['db', 'f'], [q.uncached.ident('a'), q.uncached.string('b')]),
    ];
    expect(
      nodes.map((node) => {
        const generic = new DefaultWriter(node.kind, node.body);
        return [node.structuralText() === generic.structuralText(), node.kind];
      }),
    ).toEqual(nodes.map((node) => [true, node.kind]));
  });

  it('writes an alias or a name inline, as the string it was before names became nodes', () => {
    const name = q.uncached.unqualifiedIdentifier('b');
    const reference = `{"\\u0000":"${name.exactKey}"}`;
    const window = q.uncached.windowSpecification({});
    const texts = Object.fromEntries(
      [
        q.uncached.aliasedSelectItem(q.uncached.selectItem(q.uncached.ident('a')), name),
        q.uncached.aliasedRelation(q.uncached.ident('t'), name),
        q.uncached.cte(name, q.uncached.syntax.statement('SELECT 1')),
        q.uncached.cse(name, q.uncached.number(1)),
        q.uncached.namedWindow(name, window),
        q.uncached.windowReference(name),
        q.uncached.selectStar(name),
        q.uncached.selectStar(q.uncached.ident(['db', 't'])),
      ].map((node) => [node.kind, node.structuralText()]),
    );
    expect(Object.values(texts).some((text) => text.includes(reference))).toBe(false);
    expect(texts).toEqual({
      aliased_select_item: `{"aliased_select_item":{"item":${childOf(q.uncached.selectItem(q.uncached.ident('a')))},"alias":"b"}}`,
      aliased_relation: `{"aliased_relation":{"relation":${childOf(q.uncached.ident('t'))},"alias":"b"}}`,
      cte: `{"cte":{"name":"b","body":${childOf(q.uncached.syntax.statement('SELECT 1'))}}}`,
      cse: `{"cse":{"name":"b","body":${childOf(q.uncached.number(1))}}}`,
      named_window: `{"named_window":{"name":"b","window":${childOf(window)}}}`,
      window_reference: '{"window_reference":{"name":"b"}}',
      select_star: '{"select_star":{"qualifier":["db","t"]}}',
    });
    // A name node alone keys as an identifier.
    expect(name.structuralText()).toBe('{"identifier":"b"}');
  });

  it('is the structural key for a node without a native, authored, or invocation node', () => {
    const plain = q.uncached.call('f', [
      q.uncached.binary(q.uncached.ident('a'), { equal: {} }, q.uncached.number(1)),
    ]);
    const native = q.uncached.call('f', [q.uncached.native(q.uncached.ident('a'), 'clickhouse')]);
    const template = q.template({ value: 'expression' }, ({ value }, tq) => tq.call('f', [value]));
    const bound = q.uncached.call('g', [template.bind({ value: q.uncached.number(1) })]);
    const refused = q.uncached.param('p', new Map(), 'json');
    expect({
      plain: plain.exactKey === structuralKey(plain),
      native: native.exactKey === structuralKey(native),
      nativeStructural:
        structuralKey(native) === structuralKey(q.uncached.call('f', [q.uncached.ident('a')])),
      bound: bound.exactKey === structuralKey(bound),
      boundStructural:
        structuralKey(bound) ===
        structuralKey(q.uncached.call('g', [q.uncached.call('f', [q.uncached.number(1)])])),
      refusedStructural:
        structuralKey(refused) === structuralKey(q.uncached.param('p', {}, 'json')),
    }).toEqual({
      plain: true,
      native: false,
      nativeStructural: true,
      bound: false,
      boundStructural: true,
      refusedStructural: true,
    });
  });
});

/** The child reference that a key text writes for `node`. */
function childOf(node: QueryNode): string {
  return `{"\\u0000":"${node.exactKey}"}`;
}
