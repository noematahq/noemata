import { describe, expect, it } from 'vitest';
import { ASTCapacityError, ASTRegionDisposedError, ASTStaleFragmentError } from './ast_errors.ts';
import type { ASTFragment } from './ast_fragment.ts';
import { ASTReader } from './ast_reader.ts';
import { ASTRegion } from './ast_region.ts';
import {
  AST_FLAG_HOLE,
  AST_FLAG_PARAMETER,
  AST_MAX_FIELDS,
  AST_MAX_PAYLOAD,
  AST_PARAMETER,
  AST_PARAMETER_FIELDS,
  AST_REFERENCE,
  astChunkOf,
  astPayload,
} from './ast_words.ts';
import { ASTWriter } from './ast_writer.ts';
import { NODE, readTree, treeFragment, writeTree, type Tree } from './testing/ast_trees.ts';
import { createPlainRegion } from './testing/plain_region.ts';

const DIALECT_FLAG = 1 << 8;

describe('ASTWriter', () => {
  it('writes a parameter record that prints as a literal with the fields of a parameter record and the literal flag', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const fields = (fragment: ASTFragment) => {
      const reader = new ASTReader([region]);
      const offset = astPayload(reader.root(fragment));
      const { region: at, environment } = reader;
      return {
        parameter: reader.tag(at, offset) === AST_PARAMETER,
        position: reader.integer(at, offset, environment, AST_PARAMETER_FIELDS.position),
        type: reader.string(at, offset, environment, AST_PARAMETER_FIELDS.type),
        float: reader.boolean(at, offset, environment, AST_PARAMETER_FIELDS.float),
        literal: reader.boolean(at, offset, environment, AST_PARAMETER_FIELDS.literal),
        flagged: (fragment.flags & AST_FLAG_PARAMETER) !== 0,
      };
    };
    const named = writer.fragment((draft) => draft.parameter(3, 'Float64', true), null);
    const literal = writer.fragment((draft) => draft.literalParameter(3, 'Float64'), null);
    const again = writer.fragment((draft) => draft.literalParameter(3, 'Float64'), null);
    expect({
      named: fields(named),
      literal: fields(literal),
      // The record holds no value, and the flag is part of the structure.
      sameStructure: [literal.hashEquals(again), literal.hashEquals(named)],
    }).toEqual({
      named: {
        parameter: true,
        position: 3,
        type: 'Float64',
        float: true,
        literal: false,
        flagged: true,
      },
      literal: {
        parameter: true,
        position: 3,
        type: 'Float64',
        float: false,
        literal: true,
        flagged: true,
      },
      sameStructure: [true, false],
    });
  });

  it('hashes equal structures equally in every region, and a changed child changes its parents', () => {
    using first = ASTRegion.create(true);
    using second = createPlainRegion(false);
    const firstWriter = new ASTWriter(first);
    const secondWriter = new ASTWriter(second);
    treeFragment(secondWriter, () => ({ name: 'padding', items: ['b', 'a'] }));
    const tree: Tree = { name: 'a', items: ['b', { name: 'c', flag: true }] };
    const parent = (writer: ASTWriter, child: ASTFragment) =>
      treeFragment(writer, (draft) => ({ name: 'p', items: [{ word: draft.reference(child) }] }));
    const a = treeFragment(firstWriter, () => tree);
    const b = treeFragment(secondWriter, () => tree);
    const changed = treeFragment(secondWriter, () => ({
      name: 'a',
      items: ['b', { name: 'c', flag: false }],
    }));
    expect({
      digits: /^[0-9a-f]{32}$/.test(a.hash),
      equal: [a.hash === b.hash, a.hashEquals(b)],
      changed: [a.hash === changed.hash, a.hashEquals(changed)],
      moved:
        treeFragment(firstWriter, () => ({ name: 'a', items: ['b'], flag: { name: 'c' } })).hash ===
        a.hash,
      reordered:
        treeFragment(firstWriter, (draft) => {
          const child = writeTree(draft, { name: 'c', flag: true });
          draft.string('unused');
          return { name: 'a', items: ['b', { word: child }] };
        }).hash === a.hash,
      parents: parent(firstWriter, a).hash === parent(secondWriter, b).hash,
      changedParents: parent(firstWriter, a).hash === parent(secondWriter, changed).hash,
      inline:
        treeFragment(firstWriter, () => ({ name: 'p', items: [tree] })).hash ===
        parent(firstWriter, a).hash,
    }).toEqual({
      digits: true,
      equal: [true, true],
      changed: [false, false],
      moved: false,
      // The hash does not depend on the order in which the items were written.
      reordered: true,
      parents: true,
      changedParents: false,
      // A referenced child hashes as the same child written inline.
      inline: true,
    });
  });

  it('combines the flags of a fragment with the flags of the fragments it references', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    const flags = (of: ASTFragment) => ({
      parameter: (of.flags & AST_FLAG_PARAMETER) !== 0,
      hole: (of.flags & AST_FLAG_HOLE) !== 0,
      dialect: (of.flags & DIALECT_FLAG) !== 0,
    });
    const plain = treeFragment(writer, () => ({ name: 'a' }));
    const body = treeFragment(writer, (draft) => {
      draft.flag(DIALECT_FLAG);
      return { name: { word: draft.hole(0) } };
    });
    const parameter = treeFragment(writer, (draft) => ({
      name: { word: draft.parameter(0, null, true) },
    }));
    expect({
      plain: flags(plain),
      body: flags(body),
      parameter: flags(parameter),
      referenced: flags(
        treeFragment(writer, (draft) => [
          { word: draft.reference(body) },
          { word: draft.reference(parameter) },
        ]),
      ),
      composed: flags(
        treeFragment(writer, (draft) => ({
          word: draft.composition(body, writeTree(draft, ['a'])),
        })),
      ),
      boundNoName: flags(
        treeFragment(writer, (draft) => ({ word: draft.binding(body, writeTree(draft, [])) })),
      ),
      // A binding that gives a name a position makes the name a parameter of the statement.
      boundName: flags(
        treeFragment(writer, (draft) => ({
          word: draft.binding(plain, writeTree(draft, ['low', { word: draft.integer(0) }])),
        })),
      ),
      afterNested: flags(
        treeFragment(writer, () => {
          treeFragment(writer, (nested) => ({ name: { word: nested.hole(0) } }));
          return { name: 'outer' };
        }),
      ),
    }).toEqual({
      plain: { parameter: false, hole: false, dialect: false },
      body: { parameter: false, hole: true, dialect: true },
      parameter: { parameter: true, hole: false, dialect: false },
      referenced: { parameter: true, hole: true, dialect: true },
      composed: { parameter: false, hole: false, dialect: true },
      boundNoName: { parameter: false, hole: true, dialect: true },
      boundName: { parameter: true, hole: false, dialect: false },
      afterNested: { parameter: false, hole: false, dialect: false },
    });
  });

  it('writes a fragment while another fragment is being written, and drops a draft whose build throws', () => {
    using kept = ASTRegion.create(true);
    using run = ASTRegion.create(false);
    const keptWriter = new ASTWriter(kept);
    const runWriter = new ASTWriter(run);
    expect(() =>
      treeFragment(runWriter, (draft) => {
        draft.string('dropped');
        draft.list(3);
        throw new Error('build failed');
      }),
    ).toThrow('build failed');
    const root = treeFragment(runWriter, (draft) => {
      const before = writeTree(draft, { name: 'before' });
      const child = treeFragment(keptWriter, () => ({ name: 'child', items: ['kept'] }));
      return { name: 'root', items: [{ word: before }, { word: draft.reference(child) }, 'after'] };
    });
    expect(readTree(root, [run, kept])).toEqual({
      name: 'root',
      items: [{ name: 'before' }, { name: 'child', items: ['kept'] }, 'after'],
    });
  });

  it('copies a fragment of another region with its hash, its flags and its references', () => {
    using kept = ASTRegion.create(true);
    using run = ASTRegion.create(false);
    using target = createPlainRegion(false);
    const runWriter = new ASTWriter(run);
    const child = treeFragment(new ASTWriter(kept), () => ({ name: 'child', items: ['kept'] }));
    treeFragment(runWriter, () => ({ name: 'padding', items: ['b', 'a'] }));
    const source = treeFragment(runWriter, (draft) => {
      draft.flag(DIALECT_FLAG);
      return {
        name: 'root',
        items: [
          { name: 'a', flag: true, items: ['b', []] },
          { word: draft.reference(child) },
          { word: draft.parameter(2, 'Int64', false) },
          'b',
        ],
        flag: { word: draft.binding(child, writeTree(draft, ['low', { word: draft.integer(0) }])) },
      };
    });
    const targetWriter = new ASTWriter(target);
    const whole = targetWriter.fragment((draft) => draft.copy(source), null);
    // The copy follows other items of the draft and is one element of a list.
    const nested = treeFragment(targetWriter, (draft) => [
      { name: 'before', items: ['a'] },
      { word: draft.copy(source) },
      'after',
    ]);
    const inline = treeFragment(targetWriter, (draft) => [
      { name: 'before', items: ['a'] },
      { word: draft.reference(source) },
      'after',
    ]);
    const stringRoot = treeFragment(runWriter, () => 'text');
    const holed = treeFragment(runWriter, (draft) => ({ name: { word: draft.hole(1) } }));
    const holedCopy = targetWriter.fragment((draft) => draft.copy(holed), null);
    const tree = readTree(source, [run, kept]);
    expect({
      hash: [whole.hash === source.hash, whole.hashEquals(source), nested.hashEquals(inline)],
      flags: whole.flags === source.flags,
      holed: [holedCopy.hashEquals(holed), holedCopy.flags === holed.flags, holed.flags],
      length: whole.length === source.length,
      tree: readTree(whole, [target, kept]),
      nested: readTree(nested, [target, kept]),
      stringRoot: readTree(
        targetWriter.fragment((draft) => draft.copy(stringRoot), null),
        [target],
      ),
    }).toEqual({
      hash: [true, true, true],
      flags: true,
      holed: [true, true, AST_FLAG_HOLE],
      length: true,
      tree,
      nested: [{ name: 'before', items: ['a'] }, tree, 'after'],
      stringRoot: 'text',
    });
    run.free(astChunkOf(source.offset));
    expect(() => targetWriter.fragment((draft) => draft.copy(source), null)).toThrow(
      ASTStaleFragmentError,
    );
  });

  it('copies the fragments a root reaches into another region, with references to the copies', () => {
    using other = ASTRegion.create(true);
    using run = ASTRegion.create(false);
    using target = ASTRegion.create(true);
    const runWriter = ASTWriter.recording(run);
    const child = treeFragment(new ASTWriter(other), () => ({ name: 'child', items: ['kept'] }));
    // A fragment that the root does not reach, such as the first composition of a kept node.
    treeFragment(runWriter, () => ({ name: 'unreached' }));
    const leaf = treeFragment(runWriter, () => ({ name: 'leaf', items: ['a'] }));
    leaf.readTables = ['t'];
    leaf.placeholders = [{ name: 'p', type: 'String' }];
    const body = treeFragment(runWriter, (draft) => ({
      name: 'body',
      items: [{ word: draft.hole(0) }],
    }));
    const tree = treeFragment(runWriter, (draft) => ({
      name: 'tree',
      items: [
        { word: draft.reference(leaf) },
        { word: draft.composition(body, writeTree(draft, [{ name: 'argument' }])) },
        { word: draft.reference(child) },
      ],
    }));
    const root = runWriter.fragment(
      (draft) => draft.binding(tree, writeTree(draft, ['p', { word: draft.integer(0) }])),
      null,
    );
    const sources = [leaf, body, tree, root];
    const before = readTree(root, [run, other]);
    const targetWriter = ASTWriter.recording(target);
    const copied = targetWriter.copyReachable(root, runWriter.written);
    run.reset();
    const copiedLeaf = copied.copies[0]!;
    expect({
      count: copied.copies.length,
      written: targetWriter.written.length,
      rootIsLast: copied.root === copied.copies.at(-1),
      regions: copied.copies.every((copy) => copy.region === target),
      hashes: copied.copies.map((copy, index) => copy.hashEquals(sources[index]!)),
      flags: copied.copies.map((copy, index) => copy.flags === sources[index]!.flags),
      facts: { readTables: copiedLeaf.readTables, placeholders: copiedLeaf.placeholders },
      // The run region was reset, so the copies read nothing of it.
      tree: readTree(copied.root, [target, other]),
    }).toEqual({
      count: 4,
      written: 4,
      rootIsLast: true,
      regions: true,
      hashes: [true, true, true, true],
      flags: [true, true, true, true],
      facts: { readTables: ['t'], placeholders: [{ name: 'p', type: 'String' }] },
      tree: before,
    });
  });

  it('rejects a copy whose root references a fragment of its region that the list does not hold', () => {
    using run = ASTRegion.create(false);
    using target = ASTRegion.create(true);
    const runWriter = ASTWriter.recording(run);
    const leaf = treeFragment(runWriter, () => ({ name: 'leaf' }));
    const root = treeFragment(runWriter, (draft) => ({ items: [{ word: draft.reference(leaf) }] }));
    expect(() => new ASTWriter(target).copyReachable(root, [root])).toThrow(TypeError);
  });

  it('rejects every value that the format cannot store', () => {
    using region = ASTRegion.create(false);
    const writer = new ASTWriter(region);
    /** Whether a fragment whose build makes `write` is stored. */
    const outcome = (write: (draft: ASTWriter) => void): string => {
      try {
        writer.fragment((draft) => {
          write(draft);
          return draft.list(0);
        }, null);
        return 'stored';
      } catch (error) {
        return ASTCapacityError.is(error) ? 'rejected' : String(error);
      }
    };
    const word = 0;
    expect({
      integer: {
        largest: outcome((draft) => draft.integer(AST_MAX_PAYLOAD)),
        aboveLargest: outcome((draft) => draft.integer(AST_MAX_PAYLOAD + 1)),
        negative: outcome((draft) => draft.integer(-1)),
        fraction: outcome((draft) => draft.integer(1.5)),
        notANumber: outcome((draft) => draft.integer(Number.NaN)),
        parameterPosition: outcome((draft) => draft.parameter(-1, null, false)),
      },
      hole: {
        largest: outcome((draft) => draft.hole(AST_MAX_PAYLOAD)),
        aboveLargest: outcome((draft) => draft.hole(AST_MAX_PAYLOAD + 1)),
        negative: outcome((draft) => draft.hole(-1)),
        fraction: outcome((draft) => draft.hole(0.5)),
      },
      record: {
        largestTag: outcome((draft) => draft.record(255, 0)),
        tagAboveLargest: outcome((draft) => draft.record(265, 1)),
        listTag: outcome((draft) => draft.record(0, 0)),
        referenceTag: outcome((draft) => draft.record(AST_REFERENCE, 0b11)),
        everyField: outcome((draft) => draft.record(NODE, 2 ** AST_MAX_FIELDS - 1)),
        maskAboveEveryField: outcome((draft) => draft.record(NODE, 2 ** AST_MAX_FIELDS)),
      },
      put: {
        heldField: outcome((draft) => draft.put(draft.record(NODE, 0b100), 2, word)),
        fieldOutsideMask: outcome((draft) => draft.put(draft.record(NODE, 0b100), 1, word)),
        // `1 << 32` is `1`, which is the bit of field 0.
        fieldAboveLargest: outcome((draft) => draft.put(draft.record(NODE, 0b1), 32, word)),
        negativeField: outcome((draft) => draft.put(draft.record(NODE, 0b1), -32, word)),
      },
      list: {
        lengthAboveLargest: outcome((draft) => draft.list(2 ** AST_MAX_FIELDS)),
        negativeLength: outcome((draft) => draft.list(-1)),
        fractionLength: outcome((draft) => draft.list(1.5)),
      },
      element: {
        last: outcome((draft) => draft.element(draft.list(2), 1, word)),
        atLength: outcome((draft) => draft.element(draft.list(2), 2, word)),
        negative: outcome((draft) => draft.element(draft.list(2), -1, word)),
        ofEmptyList: outcome((draft) => draft.element(draft.list(0), 0, word)),
      },
    }).toEqual({
      integer: {
        largest: 'stored',
        aboveLargest: 'rejected',
        negative: 'rejected',
        fraction: 'rejected',
        notANumber: 'rejected',
        parameterPosition: 'rejected',
      },
      hole: {
        largest: 'stored',
        aboveLargest: 'rejected',
        negative: 'rejected',
        fraction: 'rejected',
      },
      record: {
        largestTag: 'stored',
        tagAboveLargest: 'rejected',
        listTag: 'rejected',
        referenceTag: 'rejected',
        everyField: 'stored',
        maskAboveEveryField: 'rejected',
      },
      put: {
        heldField: 'stored',
        fieldOutsideMask: 'rejected',
        fieldAboveLargest: 'rejected',
        negativeField: 'rejected',
      },
      list: {
        lengthAboveLargest: 'rejected',
        negativeLength: 'rejected',
        fractionLength: 'rejected',
      },
      element: {
        last: 'stored',
        atLength: 'rejected',
        negative: 'rejected',
        ofEmptyList: 'rejected',
      },
    });
  });

  it('rejects a reference to a fragment whose chunk was freed or whose region is disposed', () => {
    using kept = ASTRegion.create(true);
    using run = ASTRegion.create(false);
    const runWriter = new ASTWriter(run);
    const child = treeFragment(new ASTWriter(kept), () => ({ name: 'child' }));
    const uses = [
      (draft: ASTWriter) => draft.reference(child),
      (draft: ASTWriter) => draft.composition(child, draft.list(0)),
      (draft: ASTWriter) => draft.binding(child, draft.list(0)),
    ];
    const attempt = (use: (draft: ASTWriter) => number) => () => runWriter.fragment(use, null);
    kept.free(astChunkOf(child.offset));
    for (const use of uses) {
      expect(attempt(use)).toThrow(ASTStaleFragmentError);
    }
    kept[Symbol.dispose]();
    for (const use of uses) {
      expect(attempt(use)).toThrow(ASTRegionDisposedError);
    }
  });
});
