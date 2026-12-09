import { describe, expect, it } from 'vitest';
import {
  ASTRegionDisposedError,
  ASTStaleFragmentError,
  UnknownASTRegionError,
} from '../ast/ast_errors.ts';
import type { ASTFragment } from '../ast/ast_fragment.ts';
import { ASTReader } from '../ast/ast_reader.ts';
import type { ASTRegion } from '../ast/ast_region.ts';
import {
  AST_BOOLEAN,
  AST_FIRST_DIALECT_TAG,
  AST_FRAGMENT_ROOT,
  AST_HOLE,
  AST_INTEGER,
  AST_LIST_KIND,
  AST_PARAMETER,
  AST_PARAMETER_FIELDS,
  AST_STRING,
  AST_TRUE,
  astChunkOf,
  astKind,
  astPayload,
} from '../ast/ast_words.ts';
import { ASTWriter } from '../ast/ast_writer.ts';
import { createRegionOf } from '../ast/testing/plain_region.ts';
import { ASTCursors } from './ast_cursors.ts';
import {
  cursorEnvironment,
  cursorOf,
  cursorPosition,
  cursorRegion,
  NO_CURSOR,
  type Cursor,
} from './cursor.ts';

/** A test shape with the fields `name`, `items` and `flag`. */
const NODE = AST_FIRST_DIALECT_TAG;
const NAME = 0;
const ITEMS = 1;
const FLAG = 2;

/** A tree that {@link write} writes: a node, a list, a string, a boolean, or a draft word. */
type Tree =
  | string
  | boolean
  | readonly Tree[]
  | { name?: Tree; items?: Tree; flag?: Tree }
  | { word: number };

function write(writer: ASTWriter, tree: Tree): number {
  if (typeof tree === 'string') {
    return writer.string(tree);
  }
  if (typeof tree === 'boolean') {
    return writer.boolean(tree);
  }
  if (Array.isArray(tree)) {
    const list = writer.list(tree.length);
    tree.forEach((element: Tree, index) => writer.element(list, index, write(writer, element)));
    return list;
  }
  if ('word' in tree) {
    return tree.word;
  }
  const node = tree as { name?: Tree; items?: Tree; flag?: Tree };
  const fields = [node.name, node.items, node.flag];
  const record = writer.record(
    NODE,
    fields.reduce<number>((mask, field, index) => mask | (field === undefined ? 0 : 1 << index), 0),
  );
  fields.forEach((field, index) => {
    if (field !== undefined) {
      writer.put(record, index, write(writer, field));
    }
  });
  return record;
}

function fragment(writer: ASTWriter, build: (writer: ASTWriter) => Tree): ASTFragment {
  return writer.fragment((draft) => write(draft, build(draft)), null);
}

/** The value that `cursor` reads as a plain structure; an unbound hole is `{ hole: slot }`. */
function serialize(cursors: ASTCursors, cursor: Cursor): unknown {
  const word = cursors.open(cursor);
  switch (astKind(word)) {
    case 0:
      return undefined;
    case AST_STRING:
      return cursors.string(cursor);
    case AST_BOOLEAN:
      return word === AST_TRUE;
    case AST_INTEGER:
      return astPayload(word);
    case AST_HOLE:
      return { hole: astPayload(word) };
    case AST_LIST_KIND: {
      const length = cursors.length(cursor);
      const list: unknown[] = [];
      for (let index = 0; index < length; index++) {
        list.push(serialize(cursors, cursors.element(cursor, index)));
      }
      return list;
    }
    default: {
      if (cursors.tag(cursor) === AST_PARAMETER) {
        return {
          parameter: cursors.integer(cursor, AST_PARAMETER_FIELDS.position),
          type: cursors.text(cursor, AST_PARAMETER_FIELDS.type),
          float: cursors.flag(cursor, AST_PARAMETER_FIELDS.float),
        };
      }
      const out: Record<string, unknown> = {};
      for (const [name, field] of [
        ['name', NAME],
        ['items', ITEMS],
        ['flag', FLAG],
      ] as const) {
        const value = serialize(cursors, cursors.child(cursor, field));
        if (value !== undefined) {
          out[name] = value;
        }
      }
      return out;
    }
  }
}

function read(root: ASTFragment, regions: readonly ASTRegion[]): unknown {
  const cursors = new ASTCursors(regions);
  return serialize(cursors, cursors.root(root));
}

/** The number of elements that `ASTReader.elements` reads from the `items` list of the record at the root of `root`. */
function readerItemCount(root: ASTFragment, regions: readonly ASTRegion[]): number {
  const reader = new ASTReader(regions);
  const record = reader.root(root);
  const list = reader.value(reader.region, astPayload(record), reader.environment, ITEMS);
  return reader.elements(reader.region, reader.environment, list, []).length / 3;
}

/** The parts of `cursor`, with the region as its index in the reader's region list. */
function parts(cursor: Cursor): { environment: number; region: number; position: number } {
  return {
    environment: cursorEnvironment(cursor),
    region: cursorRegion(cursor),
    position: cursorPosition(cursor),
  };
}

describe('ASTCursors', () => {
  it('reads the fields of a record and the elements of a list', () => {
    using region = createRegionOf(false, false);
    const root = fragment(new ASTWriter(region), (writer) => ({
      name: 'a',
      items: ['b', true, { word: writer.integer(7) }, { name: 'c', flag: false }],
    }));
    const cursors = new ASTCursors([region]);
    const node = cursors.root(root);
    const items = cursors.child(node, ITEMS);
    const length = cursors.length(items);
    const last = cursors.element(items, 3);
    expect({
      root: parts(node),
      tag: cursors.tag(node),
      name: cursors.text(node, NAME),
      absent: [cursors.child(node, FLAG), cursors.optional(node, FLAG), cursors.flag(node, FLAG)],
      nameIsNoRecord: [cursors.tag(cursors.child(node, NAME)), cursors.text(node, ITEMS)],
      length,
      elements: [
        cursors.string(cursors.element(items, 0)),
        cursors.open(cursors.element(items, 1)) === AST_TRUE,
        astPayload(cursors.open(cursors.element(items, 2))),
      ],
      last: [cursors.tag(last), cursors.text(last, NAME), cursors.flag(last, FLAG)],
      // A boolean field that holds `false` is a held field.
      lastFlagHeld: cursors.optional(last, FLAG) !== NO_CURSOR,
      whole: serialize(cursors, node),
    }).toEqual({
      root: { environment: 0, region: 0, position: root.offset + AST_FRAGMENT_ROOT },
      tag: NODE,
      name: 'a',
      absent: [NO_CURSOR, NO_CURSOR, false],
      nameIsNoRecord: [-1, undefined],
      length: 4,
      elements: ['b', true, 7],
      last: [NODE, 'c', false],
      lastFlagHeld: true,
      whole: { name: 'a', items: ['b', true, 7, { name: 'c', flag: false }] },
    });
  });

  it('reads nothing through the cursor of an absent part', () => {
    using region = createRegionOf(false, false);
    const root = fragment(new ASTWriter(region), () => ({ name: 'a' }));
    const cursors = new ASTCursors([region]);
    // A read of a present value before the absent cursor leaves no value behind for it.
    cursors.open(cursors.root(root));
    expect({
      word: cursors.open(NO_CURSOR),
      tag: cursors.tag(NO_CURSOR),
      child: cursors.child(NO_CURSOR, NAME),
      optional: cursors.optional(NO_CURSOR, NAME),
      string: cursors.string(NO_CURSOR),
      text: cursors.text(NO_CURSOR, NAME),
      flag: cursors.flag(NO_CURSOR, FLAG),
      integer: cursors.integer(NO_CURSOR, NAME),
      length: cursors.length(NO_CURSOR),
      direct: cursors.direct(NO_CURSOR),
      unbound: cursors.unbound(NO_CURSOR),
      indirect: cursors.indirect(NO_CURSOR),
      readsRecord: cursors.readsRecord(NO_CURSOR),
    }).toEqual({
      word: 0,
      tag: -1,
      child: NO_CURSOR,
      optional: NO_CURSOR,
      string: undefined,
      text: undefined,
      flag: false,
      integer: undefined,
      length: 0,
      direct: NO_CURSOR,
      unbound: false,
      indirect: false,
      readsRecord: false,
    });
  });

  it('follows a reference into another region and into a kept region', () => {
    using kept = createRegionOf(true, true);
    using run = createRegionOf(false, false);
    const child = fragment(new ASTWriter(kept), () => ({ name: 'child', items: ['x'] }));
    const root = fragment(new ASTWriter(run), (writer) => ({
      name: 'parent',
      items: [
        { word: writer.reference(child) },
        { name: 'own' },
        { word: writer.reference(child) },
      ],
    }));
    const cursors = new ASTCursors([run, kept]);
    const items = cursors.child(cursors.root(root), ITEMS);
    const referenced = cursors.element(items, 0);
    const own = cursors.element(items, 1);
    const target = cursors.direct(referenced);
    expect({
      whole: serialize(cursors, cursors.root(root)),
      indirect: [cursors.indirect(referenced), cursors.indirect(own)],
      // The word of a reference lies in the run's region, its value in the kept region.
      holders: [cursors.region(referenced).kept, cursors.region(target).kept],
      target: parts(target),
      ownIsDirect: cursors.direct(own) === own,
      // Both references read the same record of the kept region.
      shared: cursors.direct(cursors.element(items, 2)) === target,
      chunk: cursors.chunk(target) === child.offset >>> 16,
    }).toEqual({
      whole: {
        name: 'parent',
        items: [{ name: 'child', items: ['x'] }, { name: 'own' }, { name: 'child', items: ['x'] }],
      },
      indirect: [true, false],
      holders: [false, true],
      target: { environment: 0, region: 1, position: child.offset + AST_FRAGMENT_ROOT },
      ownIsDirect: true,
      shared: true,
      chunk: true,
    });
    expect(() => read(root, [run])).toThrow(UnknownASTRegionError);
  });

  it('reads a hole as its argument: a record, a string, a spliced list and an absent value', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    const body = fragment(new ASTWriter(kept), (writer) => ({
      name: { word: writer.hole(0) },
      items: [
        'first',
        { word: writer.hole(1) },
        { word: writer.hole(2) },
        { word: writer.hole(3) },
        // The argument list of each use is shorter than this slot.
        { word: writer.hole(9) },
      ],
      flag: { word: writer.hole(2) },
    }));
    const invoke = (writer: ASTWriter, last: Tree) => {
      const args = write(writer, ['named', ['b', { name: 'c' }], { word: 0 }, last]);
      return writer.composition(body, args);
    };
    const first = fragment(new ASTWriter(run), (writer) => ({ word: invoke(writer, 'last') }));
    const second = fragment(new ASTWriter(run), (writer) => ({
      word: invoke(writer, { word: writer.parameter(4, 'Int64', false) }),
    }));
    const cursors = new ASTCursors([run, kept]);
    const node = cursors.root(first);
    const items = cursors.child(node, ITEMS);
    expect({
      first: serialize(cursors, node),
      second: read(second, [run, kept]),
      // A field that holds a hole has a cursor whatever the hole reads.
      flag: [cursors.child(node, FLAG) !== NO_CURSOR, cursors.optional(node, FLAG)],
      length: cursors.length(items),
      // An element of a spliced list is read where its argument lies, outside the composition.
      spliced: parts(cursors.element(items, 2)).environment,
      unbound: read(body, [kept]),
    }).toEqual({
      first: { name: 'named', items: ['first', 'b', { name: 'c' }, 'last'] },
      second: {
        name: 'named',
        items: ['first', 'b', { name: 'c' }, { parameter: 4, type: 'Int64', float: false }],
      },
      flag: [true, NO_CURSOR],
      length: 4,
      spliced: 0,
      // Outside a composition a hole reads as a hole, and a list keeps its stored elements.
      unbound: {
        name: { hole: 0 },
        items: ['first', { hole: 1 }, { hole: 2 }, { hole: 3 }, { hole: 9 }],
        flag: { hole: 2 },
      },
    });
  });

  it('leaves out a list element that reads no value behind a reference or a composition, as ASTReader does', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    const keptWriter = new ASTWriter(kept);
    // A fragment whose value is the argument of slot 0 of the composition around its reader.
    const slot = fragment(keptWriter, (writer) => ({ word: writer.hole(0) }));
    const body = fragment(keptWriter, (writer) => ({
      name: 'body',
      items: [
        'first',
        // Reads slot 0 of the composition of the body.
        { word: writer.reference(slot) },
        // Reads slot 1 of the composition of the body, as slot 0 of its own composition.
        { word: writer.composition(slot, write(writer, [{ word: writer.hole(1) }])) },
        'last',
      ],
    }));
    const use = (args: Tree): ASTFragment =>
      fragment(new ASTWriter(run), (writer) => ({
        word: writer.composition(body, write(writer, args)),
      }));
    const regions = [run, kept];
    const uses = {
      both: use(['x', 'y']),
      reference: use(['x']),
      composition: use([{ word: 0 }, 'y']),
    };
    const lengths = (root: ASTFragment): { cursors: number; reader: number } => {
      const cursors = new ASTCursors(regions);
      return {
        cursors: cursors.length(cursors.child(cursors.root(root), ITEMS)),
        reader: readerItemCount(root, regions),
      };
    };
    expect({
      both: [read(uses.both, regions), lengths(uses.both)],
      reference: [read(uses.reference, regions), lengths(uses.reference)],
      composition: [read(uses.composition, regions), lengths(uses.composition)],
      // Outside a composition each hole reads as itself, so the list keeps its stored elements.
      unbound: read(body, regions),
    }).toEqual({
      both: [
        { name: 'body', items: ['first', 'x', 'y', 'last'] },
        { cursors: 4, reader: 4 },
      ],
      reference: [
        { name: 'body', items: ['first', 'x', 'last'] },
        { cursors: 3, reader: 3 },
      ],
      composition: [
        { name: 'body', items: ['first', 'y', 'last'] },
        { cursors: 3, reader: 3 },
      ],
      unbound: { name: 'body', items: ['first', { hole: 0 }, { hole: 1 }, 'last'] },
    });
  });

  it('records the cursor of each word read through a hole, a reference or a composition while watched', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    const keptWriter = new ASTWriter(kept);
    const child = fragment(keptWriter, () => ({ name: 'child' }));
    const body = fragment(keptWriter, (writer) => ({
      name: { word: writer.hole(0) },
      items: ['a', { word: writer.hole(1) }, { name: 'own' }, { word: writer.reference(child) }],
      flag: true,
    }));
    const root = fragment(new ASTWriter(run), (writer) => ({
      word: writer.composition(body, write(writer, ['named', ['b', 'c']])),
    }));
    const cursors = new ASTCursors([run, kept]);
    const node = cursors.root(root);
    const record = cursors.direct(node);
    const name = cursors.child(record, NAME);
    const items = cursors.child(record, ITEMS);
    const stored = astPayload(cursors.open(items));
    const element = (index: number): Cursor =>
      cursorOf(cursorEnvironment(items), cursorRegion(items), stored + 1 + index);
    const places = new Map<Cursor, string>([
      [node, 'composition'],
      [name, 'name'],
      [element(1), 'hole element'],
      [element(3), 'reference element'],
    ]);
    const reads: Cursor[] = [];
    const recorded = (): string[] =>
      reads.splice(0).map((cursor) => places.get(cursor) ?? `position ${cursorPosition(cursor)}`);
    cursors.watch(reads);
    const steps: Record<string, string[]> = {};
    cursors.tag(record);
    cursors.flag(record, FLAG);
    cursors.open(items);
    steps['direct'] = recorded();
    cursors.tag(node);
    steps['composition'] = recorded();
    cursors.string(name);
    // The second read answers from the value the first one read, and is recorded too.
    cursors.string(name);
    steps['hole'] = recorded();
    cursors.length(items);
    steps['length'] = [...new Set(recorded())].sort();
    // The elements of the spliced list are read where the argument lies, as direct words.
    cursors.string(cursors.element(items, 1));
    cursors.tag(cursors.element(items, 3));
    steps['elements'] = recorded();
    cursors.tag(cursors.element(items, 4));
    steps['reference'] = recorded();
    cursors.watch(null);
    cursors.string(name);
    expect({ ...steps, unwatched: reads }).toEqual({
      direct: [],
      composition: ['composition'],
      hole: ['name', 'name'],
      // The count of a list depends on each element that may read a list or no value.
      length: ['hole element', 'reference element'],
      elements: [],
      reference: ['reference element'],
      unwatched: [],
    });
  });

  it('refuses a disposed region and the fragment of a freed chunk with their own errors', () => {
    const disposed = createRegionOf(false, false);
    disposed[Symbol.dispose]();
    using kept = createRegionOf(false, true);
    const freed = fragment(new ASTWriter(kept), () => ({ name: 'a' }));
    const cursors = new ASTCursors([kept]);
    const live = cursors.root(freed);
    kept.free(astChunkOf(freed.offset));
    expect(() => new ASTCursors([disposed])).toThrow(ASTRegionDisposedError);
    expect(() => cursors.root(freed)).toThrow(ASTStaleFragmentError);
    expect(live).toBe(cursorOf(0, 0, freed.offset + AST_FRAGMENT_ROOT));
  });

  it('reports a hole that no composition binds', () => {
    using region = createRegionOf(false, true);
    const body = fragment(new ASTWriter(region), (writer) => ({
      name: { word: writer.hole(0) },
      items: [{ name: 'a' }],
    }));
    const cursors = new ASTCursors([region]);
    const name = cursors.child(cursors.root(body), NAME);
    const item = cursors.element(cursors.child(cursors.root(body), ITEMS), 0);
    expect({
      unbound: [cursors.unbound(name), cursors.unbound(item)],
      indirect: [cursors.indirect(name), cursors.indirect(item)],
      tag: cursors.tag(name),
      readsRecord: cursors.readsRecord(name),
      // The hole word itself holds what the cursor reads.
      direct: cursors.direct(name) === name,
      optional: cursors.optional(cursors.root(body), NAME) === name,
    }).toEqual({
      unbound: [true, false],
      indirect: [true, false],
      tag: -1,
      readsRecord: false,
      direct: true,
      optional: true,
    });
  });

  it('reads an argument in the environment outside its composition', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    const keptWriter = new ASTWriter(kept);
    const inner = fragment(keptWriter, (writer) => ({
      name: 'inner',
      items: [{ word: writer.hole(0) }],
    }));
    // The outer body passes its own slot 1 as the inner template's slot 0.
    const outer = fragment(keptWriter, (writer) => ({
      name: { word: writer.hole(0) },
      items: [{ word: writer.composition(inner, write(writer, [{ word: writer.hole(1) }])) }],
    }));
    const root = fragment(new ASTWriter(run), (writer) => ({
      word: writer.composition(outer, write(writer, ['outer', { name: 'passed' }])),
    }));
    const cursors = new ASTCursors([run, kept]);
    const node = cursors.root(root);
    const innerNode = cursors.element(cursors.child(node, ITEMS), 0);
    const passed = cursors.element(cursors.child(innerNode, ITEMS), 0);
    expect({
      whole: serialize(cursors, node),
      environments: [
        parts(cursors.direct(node)).environment,
        parts(cursors.direct(innerNode)).environment,
        // The hole of the inner body lies in the inner environment; its value is the run's record.
        parts(passed).environment,
        parts(cursors.direct(passed)),
      ],
      passedHolder: cursors.region(cursors.direct(passed)) === run,
    }).toEqual({
      whole: { name: 'outer', items: [{ name: 'inner', items: [{ name: 'passed' }] }] },
      environments: [1, 2, 2, { environment: 0, region: 0, position: expect.any(Number) }],
      passedHolder: true,
    });
  });

  it('passes a hole through a composition without arguments to the composition around it', () => {
    using region = createRegionOf(false, false);
    const writer = new ASTWriter(region);
    const text = fragment(writer, (draft) => ({ name: { word: draft.hole(0) } }));
    const template = fragment(writer, (draft) => ({
      name: 'template',
      items: [{ word: draft.binding(text, write(draft, ['low', { word: draft.integer(7) }])) }],
    }));
    const bound = fragment(writer, (draft) => ({
      word: draft.binding(template, write(draft, ['low', { word: draft.integer(1) }])),
    }));
    const root = fragment(writer, (draft) => ({
      word: draft.composition(bound, write(draft, ['argument'])),
    }));
    expect({
      bound: read(root, [region]),
      // Without a composition that holds arguments the hole stays a hole.
      unbound: read(bound, [region]),
    }).toEqual({
      bound: { name: 'template', items: [{ name: 'argument' }] },
      unbound: { name: 'template', items: [{ name: { hole: 0 } }] },
    });
  });

  it('reads a mark record as its value', () => {
    using region = createRegionOf(false, false);
    const root = fragment(new ASTWriter(region), (writer) => ({
      name: 'outer',
      items: [{ word: writer.mark(writer.integer(3), write(writer, { name: 'marked' })) }],
    }));
    const cursors = new ASTCursors([region]);
    const marked = cursors.element(cursors.child(cursors.root(root), ITEMS), 0);
    const value = cursors.direct(marked);
    expect({
      whole: serialize(cursors, cursors.root(root)),
      tag: cursors.tag(marked),
      // A mark is no hole and no reference, and its value lies in another word of the fragment.
      indirect: cursors.indirect(marked),
      moved: value !== marked,
      value: [cursors.tag(value), cursors.text(value, NAME), cursors.direct(value) === value],
      local: cursors.local(cursors.root(root), value) === cursorPosition(value),
    }).toEqual({
      whole: { name: 'outer', items: [{ name: 'marked' }] },
      tag: NODE,
      indirect: false,
      moved: true,
      value: [NODE, 'marked', true],
      local: true,
    });
  });

  it('addresses a record reached through a hole and a reference directly, detached and by its place in a fragment', () => {
    using kept = createRegionOf(false, true);
    using run = createRegionOf(false, false);
    const keptWriter = new ASTWriter(kept);
    const child = fragment(keptWriter, () => ({ name: 'child' }));
    const body = fragment(keptWriter, (writer) => ({
      name: { word: writer.hole(0) },
      items: [{ word: writer.reference(child) }, { name: 'own' }],
    }));
    const root = fragment(new ASTWriter(run), (writer) => ({
      word: writer.composition(body, write(writer, [{ name: 'argument' }])),
    }));
    const cursors = new ASTCursors([run, kept]);
    const use = cursors.root(root);
    const head = cursors.direct(use);
    const hole = cursors.child(head, NAME);
    const argument = cursors.direct(hole);
    const items = cursors.child(head, ITEMS);
    const reference = cursors.element(items, 0);
    const own = cursors.element(items, 1);
    const detached = cursors.detached(head);
    const local = cursors.local(head, hole);
    expect({
      use: { indirect: cursors.indirect(use), readsRecord: cursors.readsRecord(use) },
      head: { ...parts(head), indirect: cursors.indirect(head), kept: cursors.region(head).kept },
      hole: {
        ...parts(hole),
        indirect: cursors.indirect(hole),
        readsRecord: cursors.readsRecord(hole),
        value: serialize(cursors, hole),
      },
      argument: {
        environment: parts(argument).environment,
        region: parts(argument).region,
        indirect: cursors.indirect(argument),
        value: serialize(cursors, argument),
      },
      reference: {
        indirect: cursors.indirect(reference),
        direct: parts(cursors.direct(reference)),
      },
      own: { indirect: cursors.indirect(own), direct: cursors.direct(own) === own },
      detached: {
        ...parts(detached),
        // Without the environment the hole of the body is unbound.
        name: serialize(cursors, cursors.child(detached, NAME)),
        local: cursors.local(detached, cursors.child(detached, NAME)) === local,
      },
      local: {
        hole: local === cursorPosition(hole),
        own: cursors.local(head, own) === cursorPosition(own),
        head: cursors.local(head, head) === cursorPosition(head),
        // The argument lies in another region and environment than the head.
        argument: cursors.local(head, argument),
        // A record of another fragment of the head's region, read in the head's environment, has a place.
        referenced:
          cursors.local(head, cursors.direct(reference)) === child.offset + AST_FRAGMENT_ROOT,
        otherEnvironment: cursors.local(detached, hole),
      },
      at: {
        hole: cursors.at(head, local) === hole,
        value: serialize(cursors, cursors.at(head, local)),
        detached: serialize(cursors, cursors.at(detached, local)),
      },
    }).toEqual({
      use: { indirect: true, readsRecord: true },
      head: {
        environment: 1,
        region: 1,
        position: body.offset + AST_FRAGMENT_ROOT,
        indirect: false,
        kept: true,
      },
      hole: {
        environment: 1,
        region: 1,
        position: expect.any(Number),
        indirect: true,
        readsRecord: true,
        value: { name: 'argument' },
      },
      argument: { environment: 0, region: 0, indirect: false, value: { name: 'argument' } },
      reference: {
        indirect: true,
        direct: { environment: 1, region: 1, position: child.offset + AST_FRAGMENT_ROOT },
      },
      own: { indirect: false, direct: true },
      detached: {
        environment: 0,
        region: 1,
        position: body.offset + AST_FRAGMENT_ROOT,
        name: { hole: 0 },
        local: true,
      },
      local: {
        hole: true,
        own: true,
        head: true,
        argument: -1,
        referenced: true,
        otherEnvironment: -1,
      },
      at: { hole: true, value: { name: 'argument' }, detached: { hole: 0 } },
    });
  });

  it('gives one environment to a composition however often a read enters it', () => {
    using region = createRegionOf(false, false);
    const writer = new ASTWriter(region);
    const inner = fragment(writer, (draft) => ({ name: { word: draft.hole(0) } }));
    const body = fragment(writer, (draft) => ({
      name: { word: draft.hole(0) },
      items: [{ word: draft.composition(inner, write(draft, [{ word: draft.hole(0) }])) }],
    }));
    const root = fragment(writer, (draft) => ({
      items: [
        { word: draft.composition(body, write(draft, ['first'])) },
        { word: draft.composition(body, write(draft, ['second'])) },
      ],
    }));
    const cursors = new ASTCursors([region]);
    const uses = cursors.child(cursors.root(root), ITEMS);
    const environments = new Set<number>();
    const names = new Set<unknown>();
    // The two uses are read in turn, so no read repeats the read before it.
    for (let round = 0; round < 3000; round++) {
      for (let index = 0; index < 2; index++) {
        const use = cursors.element(uses, index);
        const nested = cursors.element(cursors.child(use, ITEMS), 0);
        environments.add(cursorEnvironment(cursors.direct(use)));
        environments.add(cursorEnvironment(cursors.direct(nested)));
        names.add(cursors.text(use, NAME));
        names.add(cursors.text(nested, NAME));
      }
    }
    expect({ environments: [...environments].sort(), names: [...names].sort() }).toEqual({
      environments: [1, 2, 3, 4],
      names: ['first', 'second'],
    });
  });

  it('finds the position of a named parameter in the innermost composition that lists it', () => {
    using region = createRegionOf(false, false);
    const writer = new ASTWriter(region);
    const text = fragment(writer, () => ({ name: 'text' }));
    const template = fragment(writer, (draft) => ({
      name: 'template',
      items: [
        {
          word: draft.binding(
            text,
            write(draft, ['low', { word: draft.integer(7) }, 'mid', 'renamed', 'gone', 'nowhere']),
          ),
        },
      ],
    }));
    const root = fragment(writer, (draft) => ({
      word: draft.binding(
        template,
        write(draft, ['low', { word: draft.integer(1) }, 'high', { word: draft.integer(2) }]),
      ),
    }));
    const cursors = new ASTCursors([region]);
    const outer = cursors.root(root);
    const inner = cursors.element(cursors.child(outer, ITEMS), 0);
    const position = (cursor: Cursor, name: string) => cursors.boundPosition(cursor, name);
    expect({
      record: [cursors.text(inner, NAME), cursors.text(outer, NAME)],
      inner: {
        // The innermost composition that lists the name decides.
        low: position(inner, 'low'),
        // A name that the innermost composition does not list reads the composition around it.
        high: position(inner, 'high'),
        // A renamed name reads the compositions around the rename under its new name.
        mid: position(inner, 'mid'),
        gone: position(inner, 'gone'),
        missing: position(inner, 'missing'),
      },
      outer: { low: position(outer, 'low'), mid: position(outer, 'mid') },
      // Outside every composition no name has a position.
      detached: position(cursors.detached(cursors.direct(inner)), 'low'),
    }).toEqual({
      record: ['text', 'template'],
      inner: { low: 7, high: 2, mid: -1, gone: -1, missing: -1 },
      outer: { low: 1, mid: -1 },
      detached: -1,
    });
  });

  it('builds the cursor of a root from the index of its region in the region list', () => {
    using first = createRegionOf(false, false);
    using second = createRegionOf(false, true);
    using other = createRegionOf(false, false);
    const root = fragment(new ASTWriter(second), () => ({ name: 'a' }));
    const cursors = new ASTCursors([first, second]);
    expect(cursors.root(root)).toBe(cursorOf(0, 1, root.offset + AST_FRAGMENT_ROOT));
    expect(() => cursors.root(fragment(new ASTWriter(other), () => ({ name: 'b' })))).toThrow(
      UnknownASTRegionError,
    );
  });
});
