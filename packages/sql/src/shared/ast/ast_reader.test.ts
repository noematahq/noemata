import { describe, expect, it } from 'vitest';
import {
  ASTRegionDisposedError,
  DuplicateASTRegionError,
  ASTStaleFragmentError,
  UnfilledASTHoleError,
  UnknownASTRegionError,
} from './ast_errors.ts';
import { ASTReader } from './ast_reader.ts';
import { ASTRegion } from './ast_region.ts';
import {
  AST_COMPOSITION_FIELDS,
  AST_FRAGMENT_ROOT,
  AST_HOLE,
  AST_MARK_FIELDS,
  AST_TRUE,
  astChunkOf,
  astKind,
  astPayload,
} from './ast_words.ts';
import { ASTWriter } from './ast_writer.ts';
import {
  NODE,
  NODE_FIELDS,
  readTree,
  treeFragment,
  writeTree,
  type Tree,
} from './testing/ast_trees.ts';
import { adoptRegion, createPlainRegion, regionBuffers } from './testing/plain_region.ts';

const { name: NAME, items: ITEMS, flag: FLAG } = NODE_FIELDS;

/** The name of `error` when it is one of the format's errors. */
function thrownBy(read: () => unknown): string {
  try {
    read();
    return 'nothing';
  } catch (error) {
    return error instanceof Error ? error.name : String(error);
  }
}

describe('ASTReader', () => {
  it('reads the stored words of a record and a list in place', () => {
    using region = ASTRegion.create(false);
    const root = treeFragment(new ASTWriter(region), () => ({ name: 'a', items: ['b', true] }));
    const reader = new ASTReader([region]);
    const node = astPayload(root.root);
    const items = astPayload(reader.field(0, node, ITEMS));
    expect({
      tag: reader.tag(0, node),
      name: reader.text(0, reader.field(0, node, NAME)),
      absent: reader.field(0, node, FLAG),
      has: [reader.has(0, node, 0, ITEMS), reader.has(0, node, 0, FLAG)],
      listTag: reader.tag(0, items),
      length: reader.length(0, items),
      elements: [reader.text(0, reader.element(0, items, 0)), reader.element(0, items, 1)],
      flag: reader.boolean(0, node, 0, FLAG),
    }).toEqual({
      tag: NODE,
      name: 'a',
      absent: 0,
      has: [true, false],
      listTag: 0,
      length: 2,
      elements: ['b', AST_TRUE],
      flag: false,
    });
  });

  it('follows a reference into another region', () => {
    using kept = ASTRegion.create(true);
    using run = createPlainRegion(false);
    const child = treeFragment(new ASTWriter(kept), () => ({ name: 'child', items: ['x'] }));
    const root = treeFragment(new ASTWriter(run), (writer) => ({
      name: 'parent',
      items: [
        { word: writer.reference(child) },
        { name: 'own' },
        { word: writer.reference(child) },
      ],
    }));
    expect(readTree(root, [run, kept])).toEqual({
      name: 'parent',
      items: [{ name: 'child', items: ['x'] }, { name: 'own' }, { name: 'child', items: ['x'] }],
    });
    expect(() => readTree(root, [run])).toThrow(UnknownASTRegionError);
  });

  it('reads a hole as its argument: a record, a string, a spliced list and an absent value', () => {
    using kept = ASTRegion.create(true);
    using run = ASTRegion.create(false);
    const body = treeFragment(new ASTWriter(kept), (writer) => ({
      name: { word: writer.hole(0) },
      items: [
        'first',
        { word: writer.hole(1) },
        { word: writer.hole(2) },
        { word: writer.hole(3) },
      ],
      flag: { word: writer.hole(2) },
    }));
    const invoke = (writer: ASTWriter, last: Tree) => {
      const args = writeTree(writer, ['named', ['b', { name: 'c' }], { word: 0 }, last]);
      return writer.composition(body, args);
    };
    const first = treeFragment(new ASTWriter(run), (writer) => ({ word: invoke(writer, 'last') }));
    const second = treeFragment(new ASTWriter(run), (writer) => ({
      word: invoke(writer, { word: writer.parameter(4, 'Int64', false) }),
    }));
    expect({
      first: readTree(first, [run, kept]),
      second: readTree(second, [run, kept]),
    }).toEqual({
      first: { name: 'named', items: ['first', 'b', { name: 'c' }, 'last'] },
      second: {
        name: 'named',
        items: ['first', 'b', { name: 'c' }, { parameter: 4, type: 'Int64', float: false }],
      },
    });
    expect(() => readTree(body, [kept])).toThrow(UnfilledASTHoleError);
  });

  it('reads an argument in the environment outside its composition', () => {
    using kept = ASTRegion.create(true);
    using run = ASTRegion.create(false);
    const keptWriter = new ASTWriter(kept);
    const inner = treeFragment(keptWriter, (writer) => ({
      name: 'inner',
      items: [{ word: writer.hole(0) }],
    }));
    // The outer body passes its own slot 1 as the inner template's slot 0.
    const outer = treeFragment(keptWriter, (writer) => ({
      name: { word: writer.hole(0) },
      items: [{ word: writer.composition(inner, writeTree(writer, [{ word: writer.hole(1) }])) }],
    }));
    const root = treeFragment(new ASTWriter(run), (writer) => ({
      word: writer.composition(outer, writeTree(writer, ['outer', { name: 'passed' }])),
    }));
    expect(readTree(root, [run, kept])).toEqual({
      name: 'outer',
      items: [{ name: 'inner', items: [{ name: 'passed' }] }],
    });
  });

  it('yields the environment of a composition as an integer for explicit steps', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const body = treeFragment(writer, (draft) => ({ name: { word: draft.hole(0) } }));
    const root = treeFragment(writer, (draft) => ({
      items: [{ word: draft.composition(body, writeTree(draft, ['argument'])) }],
    }));
    const reader = new ASTReader([region]);
    const items = astPayload(reader.field(0, astPayload(root.root), ITEMS));
    const composition = astPayload(reader.element(0, items, 0));
    const environment = reader.enter(0, composition, 0);
    const argument = reader.argument(environment, 0);
    expect({
      environment,
      again: reader.enter(0, composition, 0),
      argument: reader.text(reader.region, argument),
      argumentEnvironment: reader.environment,
      missing: reader.argument(environment, 5),
    }).toEqual({
      environment: 1,
      again: 1,
      argument: 'argument',
      argumentEnvironment: 0,
      missing: 0,
    });
  });

  it('gives the elements of a list the same environments when the list is read again', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const body = treeFragment(writer, (draft) => ({ name: { word: draft.hole(0) } }));
    const nested = treeFragment(writer, (draft) => ({
      word: draft.composition(body, writeTree(draft, [{ word: draft.hole(0) }])),
    }));
    const root = treeFragment(writer, (draft) => {
      const shared = draft.composition(body, writeTree(draft, ['shared']));
      return [
        { word: draft.composition(nested, writeTree(draft, ['a'])) },
        // One composition record in two elements takes one frame.
        { word: shared },
        { word: shared },
        { word: draft.composition(body, writeTree(draft, ['b'])) },
      ];
    });
    const reader = new ASTReader([region]);
    const list = reader.root(root);
    const first = reader.elements(0, 0, list, []);
    const again = reader.elements(0, 0, list, []);
    const environments = (elements: number[]) => elements.filter((_, index) => index % 3 === 2);
    expect({
      environments: environments(first),
      again: environments(again),
      names: [0, 1, 2, 3].map((index) =>
        reader.string(0, astPayload(again[index * 3 + 1]!), again[index * 3 + 2]!, NAME),
      ),
      // The next composition entered takes the frame after the frames of the list.
      next: reader.enter(0, astPayload(reader.element(0, astPayload(list), 3)), 7),
    }).toEqual({
      environments: [2, 3, 3, 4],
      again: [2, 3, 3, 4],
      names: ['a', 'shared', 'shared', 'b'],
      next: 5,
    });
  });

  it('gives a composition one environment however many compositions are entered between two reads', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const body = treeFragment(writer, (draft) => ({ name: { word: draft.hole(0) } }));
    const root = treeFragment(writer, (draft) =>
      Array.from({ length: 40 }, (_, index) => ({
        word: draft.composition(body, writeTree(draft, [`a${index}`])),
      })),
    );
    const reader = new ASTReader([region]);
    const list = astPayload(reader.root(root));
    const records = Array.from({ length: 40 }, (_, index) =>
      astPayload(reader.element(0, list, index)),
    );
    const first = records.map((record) => reader.enter(0, record, 0));
    const reversed = records.map((record) => reader.enter(0, record, 0)).reverse();
    const again = records.toReversed().map((record) => reader.enter(0, record, 0));
    expect({
      first,
      reversed: reversed.toReversed(),
      again: again.toReversed(),
      // The same record read in another environment is another composition.
      inside: [reader.enter(0, records[0]!, 5), reader.enter(0, records[0]!, 5)],
      names: first.map((environment) => reader.text(0, reader.argument(environment, 0))),
    }).toEqual({
      first: Array.from({ length: 40 }, (_, index) => index + 1),
      reversed: Array.from({ length: 40 }, (_, index) => index + 1),
      again: Array.from({ length: 40 }, (_, index) => index + 1),
      inside: [41, 41],
      names: Array.from({ length: 40 }, (_, index) => `a${index}`),
    });
  });

  it('resolves the word at an offset and reports the offset of the word that holds the value', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const other = treeFragment(writer, () => ({ name: 'other' }));
    const body = treeFragment(writer, (draft) => ({
      name: { word: draft.hole(0) },
      flag: { word: draft.hole(4) },
    }));
    const root = treeFragment(writer, (draft) => ({
      name: 'plain',
      items: [
        { word: draft.reference(other) },
        { word: draft.composition(body, writeTree(draft, ['argument'])) },
        { word: draft.mark(draft.integer(6), writeTree(draft, { name: 'marked' })) },
      ],
    }));
    const reader = new ASTReader([region]);
    const node = astPayload(reader.root(root));
    const items = astPayload(reader.field(0, node, ITEMS));
    const composition = astPayload(reader.element(0, items, 1));
    const mark = astPayload(reader.element(0, items, 2));
    const bodyNode = astPayload(body.root);
    const read = (environment: number, position: number) => {
      const word = reader.resolveAt(0, environment, position);
      return {
        word,
        position: reader.position,
        environment: reader.environment,
        mark: reader.mark,
      };
    };
    const name = reader.fieldPosition(0, node, NAME);
    const plain = read(0, name);
    const reference = read(0, items + 1);
    const entered = read(0, items + 2);
    const marked = read(0, items + 3);
    const hole = reader.fieldPosition(0, bodyNode, NAME);
    const filled = read(entered.environment, hole);
    const short = read(entered.environment, reader.fieldPosition(0, bodyNode, FLAG));
    const unfilled = read(0, hole);
    expect({
      absentField: reader.fieldPosition(0, node, FLAG),
      plain: [reader.text(0, plain.word), plain.position === name],
      reference: [
        reference.word === other.root,
        reference.position === other.offset + AST_FRAGMENT_ROOT,
      ],
      entered: [
        entered.word === body.root,
        entered.position === body.offset + AST_FRAGMENT_ROOT,
        entered.environment,
        reader.enter(0, composition, 0),
      ],
      marked: [
        marked.position === reader.fieldPosition(0, mark, AST_MARK_FIELDS.value),
        marked.mark,
        reader.string(0, astPayload(marked.word), 0, NAME),
      ],
      filled: [
        reader.text(0, filled.word),
        filled.position ===
          astPayload(reader.field(0, composition, AST_COMPOSITION_FIELDS.arguments)) + 1,
        filled.environment,
      ],
      short: [short.word, short.position],
      // Outside every composition the hole is the value, where a resolve of its word throws.
      unfilled: [astKind(unfilled.word) === AST_HOLE, unfilled.position === hole],
      resolved: thrownBy(() => reader.resolve(0, 0, reader.field(0, bodyNode, NAME))),
    }).toEqual({
      absentField: -1,
      plain: ['plain', true],
      reference: [true, true],
      entered: [true, true, 1, 1],
      marked: [true, 6, 'marked'],
      filled: ['argument', true, 0],
      short: [0, -1],
      unfilled: [true, true],
      resolved: UnfilledASTHoleError.name,
    });
  });

  it('finds the position of a name in the innermost composition that binds it', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const text = treeFragment(writer, (draft) => ({ name: { word: draft.hole(0) } }));
    const template = treeFragment(writer, (draft) => ({
      name: 'template',
      items: [{ word: draft.binding(text, writeTree(draft, ['low', { word: draft.integer(7) }])) }],
    }));
    const bound = treeFragment(writer, (draft) => ({
      word: draft.binding(
        template,
        writeTree(draft, ['low', { word: draft.integer(1) }, 'high', { word: draft.integer(2) }]),
      ),
    }));
    const root = treeFragment(writer, (draft) => ({
      word: draft.composition(bound, writeTree(draft, ['argument'])),
    }));
    const reader = new ASTReader([region]);
    const node = astPayload(reader.root(root));
    const outer = reader.environment;
    const items = astPayload(reader.value(0, node, outer, ITEMS));
    const inner = astPayload(reader.resolve(0, reader.environment, reader.element(0, items, 0)));
    const innerEnvironment = reader.environment;
    expect({
      // A hole passes the compositions that hold no arguments.
      hole: reader.string(0, inner, innerEnvironment, NAME),
      inner: [
        reader.boundPosition(innerEnvironment, 'low'),
        reader.boundPosition(innerEnvironment, 'high'),
      ],
      outer: [reader.boundPosition(outer, 'low'), reader.boundPosition(outer, 'other')],
      // Outside every composition no name has a position.
      unbound: reader.boundPosition(0, 'low'),
    }).toEqual({ hole: 'argument', inner: [7, 2], outer: [1, -1], unbound: -1 });
  });

  it('reads a renamed name under its new name in the compositions outside the rename', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const text = treeFragment(writer, () => ({ name: 'text' }));
    const renamed = treeFragment(writer, (draft) => ({
      word: draft.binding(text, writeTree(draft, ['x', 'x_1', 'y', 'y_1'])),
    }));
    const root = treeFragment(writer, (draft) => ({
      word: draft.binding(renamed, writeTree(draft, ['x_1', { word: draft.integer(3) }, 'x', 'z'])),
    }));
    const reader = new ASTReader([region]);
    const node = astPayload(reader.root(root));
    const inner = reader.environment;
    expect({
      position: [reader.boundPosition(inner, 'x'), reader.boundPosition(inner, 'y')],
      name: [reader.boundName(inner, 'x'), reader.boundName(inner, 'y')],
      text: reader.string(0, node, inner, NAME),
    }).toEqual({ position: [3, -1], name: ['x', 'y_1'], text: 'text' });
  });

  it('rejects a fragment and a reference whose chunk was freed, and a read of a disposed region', () => {
    using kept = ASTRegion.create(true);
    using run = ASTRegion.create(false);
    const keptWriter = new ASTWriter(kept);
    const child = treeFragment(keptWriter, () => ({ name: 'child' }));
    const root = treeFragment(new ASTWriter(run), (writer) => ({
      items: [{ word: writer.reference(child) }],
    }));
    const live = readTree(root, [run, kept]);
    kept.free(astChunkOf(child.offset));
    const freed = {
      root: thrownBy(() => new ASTReader([kept]).root(child)),
      reference: thrownBy(() => readTree(root, [run, kept])),
    };
    // The freed chunk takes the next fragment at the offset of the freed one.
    const reused = treeFragment(keptWriter, () => ({ name: 'other' }));
    const afterReuse = {
      sameOffset: reused.offset === child.offset,
      root: thrownBy(() => new ASTReader([kept]).root(child)),
      reference: thrownBy(() => readTree(root, [run, kept])),
      reused: readTree(reused, [kept]),
    };
    kept[Symbol.dispose]();
    expect({
      live,
      freed,
      afterReuse,
      disposed: {
        root: thrownBy(() => new ASTReader([kept]).root(reused)),
        length: thrownBy(() => reused.length),
        word: thrownBy(() => kept.word(reused.offset)),
        reference: thrownBy(() => readTree(root, [run, kept])),
      },
    }).toEqual({
      live: { items: [{ name: 'child' }] },
      freed: { root: ASTStaleFragmentError.name, reference: ASTStaleFragmentError.name },
      afterReuse: {
        sameOffset: true,
        root: ASTStaleFragmentError.name,
        reference: ASTStaleFragmentError.name,
        reused: { name: 'other' },
      },
      disposed: {
        root: ASTRegionDisposedError.name,
        length: ASTRegionDisposedError.name,
        word: ASTRegionDisposedError.name,
        reference: ASTRegionDisposedError.name,
      },
    });
  });

  it('rejects two regions with one ID', () => {
    using own = ASTRegion.create(false);
    using other = ASTRegion.create(false);
    const fragment = treeFragment(new ASTWriter(other), () => ({ name: 'a' }));
    // A view of another realm's region can have the ID of a region of this realm.
    using adopted = adoptRegion(own.id, false, regionBuffers(other));
    expect(() => new ASTReader([own, adopted])).toThrow(DuplicateASTRegionError);
    expect(new ASTReader([own, own]).regionIndex(own.id)).toBe(0);
    // The reader holds a region with the ID of the fragment's region, and it is another region.
    expect(() =>
      new ASTReader([adopted]).root(treeFragment(new ASTWriter(own), () => 'b')),
    ).toThrow(DuplicateASTRegionError);
    expect(readTree(fragment, [other])).toEqual({ name: 'a' });
  });
});
