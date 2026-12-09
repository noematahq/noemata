import { describe, expect, it } from 'vitest';
import { ASTRegionDisposedError } from './ast/ast_errors.ts';
import type { ASTFragment } from './ast/ast_fragment.ts';
import type { ASTWriter } from './ast/ast_writer.ts';
import type { InternedMark } from './interned_mark.ts';
import { KeptByOtherDialectError } from './kept_by_other_dialect_error.ts';
import { QueryInterningTableDisposedError } from './query_interning_table_errors.ts';
import { q } from './query_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import { entriesKeepingAST, releasedKeptAST } from './testing/kept_ast_entries.ts';

/** The kinds or texts of the entries of `entries`, sorted. */
function names(entries: Iterable<{ kind: string } | { text: string }>): string[] {
  return [...entries].map((entry) => ('kind' in entry ? entry.kind : entry.text)).sort();
}

describe('QueryInterningTable', () => {
  it('reads its own layer first and then each ancestor, and stores in the layer of the builders', () => {
    const store = q.table();
    const host = store.child();
    const inStore = store.cached.ident('layered_store_column');
    const inHost = host.cached.ident('layered_host_column');
    const constant = q.cached.ident('layered_process_column');
    expect({
      levels: [q.cached.layer.level, store.level, host.level],
      parents: [store.parent === q.cached.layer, host.parent === store],
      hostReadsStore: host.cached.ident('layered_store_column') === inStore,
      hostReadsProcess: host.cached.ident('layered_process_column') === constant,
      storeReadsProcess: store.cached.ident('layered_process_column') === constant,
      storeDoesNotReadHost: store.cached.ident('layered_host_column') === inHost,
      processDoesNotReadStore: q.uncached.ident('layered_store_column') === inStore,
      stored: [names(store.nodes()), names(host.nodes())],
    }).toEqual({
      levels: [1, 2, 3],
      parents: [true, true],
      hostReadsStore: true,
      hostReadsProcess: true,
      storeReadsProcess: true,
      storeDoesNotReadHost: false,
      processDoesNotReadStore: false,
      stored: [['identifier', 'identifier'], ['identifier']],
    });
  });

  it('keeps one table per sibling, so two stores share only the process table', () => {
    const first = q.table();
    const second = q.table();
    expect(first.cached.ident('sibling_column')).not.toBe(second.cached.ident('sibling_column'));
    const constant = q.cached.string('sibling_constant');
    expect(first.cached.string('sibling_constant')).toBe(constant);
    expect(second.cached.string('sibling_constant')).toBe(constant);
  });

  it('returns the node of the chain from the uncached builders and stores nothing', () => {
    const store = q.table();
    const kept = store.cached.binary(
      store.cached.ident('lookup_column'),
      { equal: {} },
      store.cached.number(1),
    );
    const before = store.size;
    const found = store.uncached.binary(
      store.uncached.ident('lookup_column'),
      { equal: {} },
      store.uncached.number(1),
    );
    const missed = store.uncached.ident('lookup_missing');
    expect({
      found: found === kept,
      missedAgain: store.uncached.ident('lookup_missing') === missed,
      level: QueryNodeBase.internedLevel(missed),
      size: store.size === before,
      layer: store.cached.layer === store && store.uncached.layer === store,
      storage: [store.cached.storage === store, store.uncached.storage],
    }).toEqual({
      found: true,
      missedAgain: false,
      level: 0,
      size: true,
      layer: true,
      storage: [true, null],
    });
  });

  it('stores no node that holds an uncached node or a node of a table below the storage', () => {
    const store = q.table();
    const host = store.child();
    const hostLeaf = host.cached.ident('held_host_column');
    const uncachedLeaf = store.uncached.ident('held_uncached_column');
    const overHost = store.cached.isNull(hostLeaf);
    const overUncached = store.cached.isNull(uncachedLeaf);
    const inHost = host.cached.isNull(hostLeaf);
    expect({
      overHost: QueryNodeBase.internedLevel(overHost),
      overUncached: QueryNodeBase.internedLevel(overUncached),
      inHost: QueryNodeBase.internedLevel(inHost),
      storeNodes: names(store.nodes()),
      probedOverHost: store.uncached.isNull(hostLeaf) === inHost,
      hostReadsItsOwn: host.uncached.isNull(hostLeaf) === inHost,
    }).toEqual({
      overHost: 0,
      overUncached: 0,
      inHost: 3,
      storeNodes: [],
      probedOverHost: false,
      hostReadsItsOwn: true,
    });
  });

  it('holds one syntax per position and text in the chain', () => {
    const store = q.table();
    const leaf = store.cached.syntax.expression('layered_syntax + 1');
    const { syntax } = leaf.body;
    const constant = q.cached.syntax.expression('layered_constant_syntax');
    const unstored = store.uncached.syntax.expression('layered_unstored_syntax').body.syntax;
    expect({
      sameLeaf: store.cached.syntax.expression('layered_syntax + 1') === leaf,
      lookup: store.uncached.syntax.expression('layered_syntax + 1') === leaf,
      table: [syntax.table === store, syntax.interned],
      known: store.knownSyntax('expression', 'layered_syntax + 1') === syntax,
      otherPosition: store.knownSyntax('statement', 'layered_syntax + 1'),
      fromProcess: store.cached.syntax.expression('layered_constant_syntax') === constant,
      unstored: [unstored.table, unstored.interned],
      texts: names(store.syntaxes()),
    }).toEqual({
      sameLeaf: true,
      lookup: true,
      table: [true, true],
      known: true,
      otherPosition: undefined,
      fromProcess: true,
      unstored: [null, false],
      texts: ['layered_syntax + 1'],
    });
  });

  it('reads no released entry after a release emptied the cache of a class and of a position', () => {
    const store = q.table();
    const column = q.cached.ident('emptied_process_column');
    const predicate = store.cached.isNull(column);
    const { syntax } = store.cached.syntax.expression('emptied_syntax').body;
    const read = () => ({
      probe: store.uncached.isNull(column),
      known: store.knownSyntax('expression', 'emptied_syntax'),
    });
    const held = read();
    store.release(store.mark());
    const emptied = read();
    const again = store.cached.isNull(column);
    const next = store.cached.syntax.expression('emptied_syntax').body.syntax;
    const stored = read();
    expect({
      held: [held.probe === predicate, held.known === syntax],
      emptied: [emptied.probe === predicate, emptied.known],
      stored: [stored.probe === again, stored.known === next],
      second: [again !== predicate, next !== syntax],
    }).toEqual({
      held: [true, true],
      emptied: [false, undefined],
      stored: [true, true],
      second: [true, true],
    });
  });

  it('lists its entries and releases those a mark did not visit, after which an equal build stores a new entry', () => {
    const store = q.table();
    const column = store.cached.ident('deleted_column');
    const predicate = store.cached.isNull(column);
    const leaf = store.cached.syntax.expression('deleted_syntax');
    const constant = q.cached.ident('deleted_process_column');
    // A syntax holds its leaf, so the leaf is no entry of the node caches.
    expect({
      nodes: names(store.nodes()),
      syntaxes: names(store.syntaxes()),
      size: store.size,
    }).toEqual({ nodes: ['identifier', 'is_null'], syntaxes: ['deleted_syntax'], size: 3 });
    const mark = store.mark();
    mark.value([predicate, constant]);
    // The mark stamps the column under the predicate, so only the syntax is released.
    const released = store.release(mark);
    const next = store.mark();
    next.value(constant);
    expect({
      released,
      unreached: store.unreached(next),
      releasedNext: store.release(next),
      ofTheParent: q.cached.ident('deleted_process_column') === constant,
      size: store.size,
      rebuilt: store.cached.ident('deleted_column') === column,
      holderStays: store.cached.isNull(column) === predicate,
      level: QueryNodeBase.internedLevel(column),
      newSyntax: store.cached.syntax.expression('deleted_syntax').body.syntax === leaf.body.syntax,
    }).toEqual({
      released: 1,
      unreached: 2,
      releasedNext: 2,
      ofTheParent: true,
      size: 0,
      rebuilt: false,
      // The released predicate stays usable, and an equal build stores a second node.
      holderStays: false,
      level: 2,
      newSyntax: false,
    });
  });
});

const TEXT = 8;

/** Writes a fragment of `words` list elements, or of one string when `words` is 0. */
function writeFragment(writer: ASTWriter, words: number): ASTFragment {
  return writer.fragment((draft, count) => {
    if (count > 0) {
      return draft.list(count);
    }
    const record = draft.record(TEXT, 1);
    draft.put(record, 0, draft.string('kept'));
    return record;
  }, words);
}

/** More words than the first chunk of a region holds, so the fragment is placed in the next chunk. */
const NEXT_CHUNK_WORDS = 3000;

/** A kept statement that a mark visits as a holder. */
class Statement {
  readonly fragments: readonly ASTFragment[];
  keptIndex = -1;
  released = false;
  #marked = 0;
  constructor(fragments: readonly ASTFragment[]) {
    this.fragments = fragments;
  }
  dropAST(): readonly ASTFragment[] {
    this.released = true;
    return this.fragments;
  }
  markInterned(mark: InternedMark): void {
    this.#marked = mark.epoch;
  }
  markedIn(mark: InternedMark): boolean {
    return this.#marked === mark.epoch;
  }
}

describe('QueryInterningTable kept AST fragments', () => {
  it('finds the table of each level in its chain', () => {
    const store = q.table();
    const host = store.child();
    expect({
      own: host.atLevel(3) === host,
      store:
        host.atLevel(QueryNodeBase.internedLevel(store.cached.ident('level_column'))) === store,
      process: host.atLevel(1) === q.cached.layer,
    }).toEqual({ own: true, store: true, process: true });
    expect(() => store.atLevel(3)).toThrow(RangeError);
    expect(() => store.atLevel(0)).toThrow(RangeError);
  });

  it('keeps a fragment on closed interned nodes and interned syntaxes, for one dialect', () => {
    using store = q.table();
    const writer = store.astWriter;
    const column = store.cached.ident('holder_column');
    const { syntax } = store.cached.syntax.expression('holder_syntax + 1').body;
    const uncached = store.uncached.ident('holder_uncached_column');
    const unstored = store.uncached.syntax.expression('holder_unstored_syntax').body.syntax;
    const before = [column.keptAST('clickhouse'), syntax.keptAST('clickhouse')];
    const fragments = [writeFragment(writer, 0), writeFragment(writer, 0)];
    column.keepAST('clickhouse', fragments[0]!);
    syntax.keepAST('clickhouse', fragments[1]!);
    expect({
      keeps: [column.keepsAST, syntax.keepsAST, uncached.keepsAST, unstored.keepsAST],
      before,
      kept: [
        column.keptAST('clickhouse') === fragments[0],
        syntax.keptAST('clickhouse') === fragments[1],
      ],
      sameWriter: store.astWriter === writer,
      region: [writer.region.kept, writer.region.live(0)],
    }).toEqual({
      keeps: [true, true, false, false],
      before: [undefined, undefined],
      kept: [true, true],
      sameWriter: true,
      region: [true, 2],
    });
    expect(() => column.keptAST('duckdb')).toThrow(KeptByOtherDialectError);
    expect(() => syntax.keepAST('duckdb', fragments[1]!)).toThrow(KeptByOtherDialectError);
  });

  it('clears the fragments of the entries a release drops and frees their chunk when the open statements closed', () => {
    using store = q.table();
    const writer = store.astWriter;
    const region = writer.region;
    const dropped = store.cached.ident('released_column');
    const droppedSyntax = store.cached.syntax.expression('released_syntax + 1').body.syntax;
    const kept = store.cached.ident('kept_column');
    const keptSyntax = store.cached.syntax.expression('kept_syntax + 1').body.syntax;
    dropped.keepAST('clickhouse', writeFragment(writer, 0));
    droppedSyntax.keepAST('clickhouse', writeFragment(writer, 0));
    const keptFragments = [writeFragment(writer, NEXT_CHUNK_WORDS), writeFragment(writer, 0)];
    kept.keepAST('clickhouse', keptFragments[0]!);
    keptSyntax.keepAST('clickhouse', keptFragments[1]!);
    const generation = region.generation(0);
    const freed = (): boolean => region.generation(0) !== generation;
    const keeping = entriesKeepingAST(store, 'clickhouse');

    const openAtRelease = store.openStatement();
    const mark = store.mark();
    mark.value([kept, keptSyntax]);
    const released = store.release(mark);
    const openedAfter = store.openStatement();
    const atRelease = freed();
    store.closeStatement(openAtRelease);
    expect({
      written: keeping.length,
      released,
      ofReleased: releasedKeptAST(store, 'clickhouse', keeping),
      dropped: [dropped.keptAST('clickhouse'), droppedSyntax.keptAST('clickhouse')],
      kept: [
        kept.keptAST('clickhouse') === keptFragments[0],
        keptSyntax.keptAST('clickhouse') === keptFragments[1],
      ],
      keeps: [kept.keepsAST, keptSyntax.keepsAST],
      live: [region.live(0), region.live(1)],
      atRelease,
      // The statement opened after the release is still open.
      statementsClosed: freed(),
    }).toEqual({
      written: 4,
      released: 2,
      ofReleased: { released: 2, stillKeeping: 0 },
      dropped: [undefined, undefined],
      kept: [true, true],
      keeps: [true, true],
      live: [0, 2],
      atRelease: false,
      statementsClosed: true,
    });
    store.closeStatement(openedAfter);
  });

  it('drops the body fragment of a template that a mark did not visit and keeps that of a visited one', () => {
    using store = q.table();
    const writer = store.astWriter;
    const region = writer.region;
    const visited = q.template({ value: 'expression' }, ({ value }, tq) => tq.call('abs', [value]));
    const unvisited = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('sign', [value]),
    );
    store.keepTemplateAST(unvisited, 'clickhouse', writeFragment(writer, 0), [0], [1], []);
    const visitedFragment = writeFragment(writer, NEXT_CHUNK_WORDS);
    store.keepTemplateAST(visited, 'clickhouse', visitedFragment, [0], [1], []);
    const generation = region.generation(0);
    const mark = store.mark();
    mark.value(visited);
    store.release(mark);
    const afterFirst = {
      unvisited: unvisited.keptAST('clickhouse'),
      visited: visited.keptAST('clickhouse') === visitedFragment,
      live: [region.live(0), region.live(1)],
      freed: region.generation(0) !== generation,
    };
    // The template that the first release dropped keeps a new fragment.
    store.keepTemplateAST(unvisited, 'clickhouse', writeFragment(writer, 0), [0], [1], []);
    store.release(store.mark());
    expect({
      afterFirst,
      afterSecond: [unvisited.keptAST('clickhouse'), visited.keptAST('clickhouse')],
      live: [region.live(0), region.live(1)],
    }).toEqual({
      afterFirst: { unvisited: undefined, visited: true, live: [0, 1], freed: true },
      afterSecond: [undefined, undefined],
      live: [0, 0],
    });
  });

  it('unlists a statement that its owner replaced, and a later release still finds every statement it lists', () => {
    using store = q.table();
    const writer = store.astWriter;
    const [first, second, third] = [0, 1, 2].map(() => new Statement([writeFragment(writer, 0)]));
    for (const statement of [first!, second!, third!]) {
      store.keepStatementAST(statement);
    }
    // The last statement moves into the index of the released one.
    store.releaseStatementAST(first!);
    const afterReplace = {
      listed: store.keptStatementCount,
      indexes: [first!.keptIndex, second!.keptIndex, third!.keptIndex],
      released: [first!.released, second!.released, third!.released],
    };
    const mark = store.mark();
    mark.holder(second!);
    store.release(mark);
    expect({
      afterReplace,
      afterRelease: {
        listed: store.keptStatementCount,
        indexes: [second!.keptIndex, third!.keptIndex],
        released: [second!.released, third!.released],
      },
      unlisted: (() => {
        try {
          store.releaseStatementAST(first!);
          return 'none';
        } catch (error) {
          return error instanceof TypeError ? 'TypeError' : String(error);
        }
      })(),
    }).toEqual({
      afterReplace: { listed: 2, indexes: [-1, 1, 0], released: [true, false, false] },
      afterRelease: { listed: 1, indexes: [0, -1], released: [false, true] },
      unlisted: 'TypeError',
    });
  });

  it('drops the fragments of a kept statement that a mark did not visit once the open statements closed', () => {
    using store = q.table();
    const writer = store.astWriter;
    const region = writer.region;
    const unvisited = new Statement([writeFragment(writer, 0), writeFragment(writer, 0)]);
    const visited = new Statement([
      writeFragment(writer, NEXT_CHUNK_WORDS),
      writeFragment(writer, 0),
    ]);
    store.keepStatementAST(unvisited);
    store.keepStatementAST(visited);
    const generation = region.generation(0);
    const executing = store.openStatement();
    const mark = store.mark();
    mark.holder(visited);
    store.release(mark);
    const atRelease = {
      live: [region.live(0), region.live(1)],
      freed: region.generation(0) !== generation,
    };
    store.closeStatement(executing);
    const afterClose = region.generation(0) !== generation;
    store.release(store.mark());
    expect({
      atRelease,
      afterClose,
      live: [region.live(0), region.live(1)],
      released: [unvisited.released, visited.released],
    }).toEqual({
      atRelease: { live: [0, 2], freed: false },
      afterClose: true,
      live: [0, 0],
      released: [true, true],
    });
  });

  it('clears every kept fragment and disposes the region when the table is disposed', () => {
    const store = q.table();
    const writer = store.astWriter;
    const column = store.cached.ident('disposed_column');
    const { syntax } = store.cached.syntax.expression('disposed_syntax').body;
    const template = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('abs', [value]),
    );
    column.keepAST('clickhouse', writeFragment(writer, 0));
    syntax.keepAST('clickhouse', writeFragment(writer, 0));
    store.keepTemplateAST(template, 'clickhouse', writeFragment(writer, 0), [0], [1], []);
    store[Symbol.dispose]();
    expect({
      region: writer.region.disposed,
      kept: [
        column.keptAST('clickhouse'),
        syntax.keptAST('clickhouse'),
        template.keptAST('clickhouse'),
      ],
      keeps: [column.keepsAST, syntax.keepsAST],
      stored: store.cached.ident('disposed_column') === column,
    }).toEqual({
      region: true,
      kept: [undefined, undefined, undefined],
      keeps: [false, false],
      stored: true,
    });
    expect(() => store.astWriter).toThrow(QueryInterningTableDisposedError);
    expect(() => writeFragment(writer, 0)).toThrow(ASTRegionDisposedError);
    expect(() => q.cached.layer[Symbol.dispose]()).toThrow(TypeError);
  });
});
