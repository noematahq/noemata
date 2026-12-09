import { describe, expect, it } from 'vitest';
import { collectGarbage } from '@noemata/dev-config/testing/collect_garbage.ts';
import {
  markSlotBinding,
  type InternedHolder,
  type InternedMark,
  type MarkedFields,
  type MarkedVariants,
} from './interned_mark.ts';
import { StaleInternedMarkError } from './interned_mark_errors.ts';
import { q, type QueryNode } from './query_node.ts';
import type { QueryInterningTable } from './query_interning_table.ts';
import { QueryObjectNode } from './query_object_node.ts';
import { RecordingInternedMark } from './testing/recording_interned_mark.ts';
import { releasedEntriesHeld } from './testing/released_entries.ts';

/** A tier node that holds values in its body and one kept value beside it. */
class OwnerNode extends QueryObjectNode<'test_owner', { readonly held: unknown }> {
  kept: unknown = undefined;

  constructor(held: unknown) {
    super('test_owner', { held });
  }

  /** Passes the body's values and the kept value to `mark`. */
  override markInterned(mark: InternedMark): void {
    mark.value(this.body.held);
    mark.value(this.kept);
  }
}

/** A holder that is no query node. */
class Holder implements InternedHolder {
  readonly values: unknown[];

  constructor(...values: unknown[]) {
    this.values = values;
  }

  markInterned(mark: InternedMark): void {
    mark.value(this.values);
  }
}

/** A class that keeps a node and does not implement `InternedHolder`. */
class Opaque {
  readonly node: unknown;

  constructor(node: unknown) {
    this.node = node;
  }
}

/** A plain value with a node, a list of nodes and a name. */
interface Sample {
  readonly node: QueryNode;
  readonly name: string;
  readonly list?: readonly QueryNode[];
}

/** What a typed mark does with each field of {@link Sample}. */
interface SampleMarks {
  node: 'mark';
  name: 'skip';
  list: 'mark';
}

/** The typed mark of {@link Sample}. */
function markSample({ node, list }: MarkedFields<Sample, SampleMarks>, mark: InternedMark): void {
  mark.node(node);
  markSlotBinding(list, mark);
}

/** A plain value that holds a {@link Sample} or a name. */
type Variant = { readonly sample: Sample } | { readonly named: string };

/** The typed mark of {@link Variant}. */
function markVariant(
  variant: MarkedVariants<Variant, { sample: 'mark'; named: 'skip' }>,
  mark: InternedMark,
): void {
  if ('sample' in variant) {
    markSample(variant.sample, mark);
  }
}

/** A holder whose mark is typed. */
class TypedHolder implements InternedHolder {
  readonly variants: readonly Variant[];

  constructor(...variants: Variant[]) {
    this.variants = variants;
  }

  markInterned(mark: InternedMark): void {
    for (const variant of this.variants) {
      markVariant(variant, mark);
    }
  }
}

/** Marks `owners` in `table` and releases the entries the mark did not reach. */
function release(table: QueryInterningTable, ...owners: unknown[]) {
  const mark = new RecordingInternedMark(table);
  mark.value(owners);
  const before = table.size;
  const released = table.release(mark);
  return { released, size: [before, table.size], unentered: mark.unenteredCounts };
}

describe('InternedMark', () => {
  it('keeps the entries that an owner reaches through bodies, kept values, arrays, objects, maps and sets', () => {
    const table = q.table();
    const { cached } = table;
    const inBody = cached.ident('mark_in_body');
    const inKept = cached.ident('mark_in_kept');
    const inMap = cached.ident('mark_in_map');
    const inSet = cached.ident('mark_in_set');
    const inHolder = cached.ident('mark_in_holder');
    const inComposite = cached.binary(
      cached.ident('mark_left'),
      { equal: {} },
      cached.number(918_271),
    );
    cached.ident('mark_unheld');
    cached.binary(cached.ident('mark_unheld_left'), { equal: {} }, cached.number(918_272));
    const owner = new OwnerNode({ nested: [inBody, { deeper: inComposite }] });
    owner.kept = new Map<unknown, unknown>([
      ['by_name', inMap],
      [inKept, new Set([inSet, new Holder(inHolder)])],
    ]);
    const result = release(table, owner);
    expect({
      ...result,
      keptAll: [inBody, inKept, inMap, inSet, inHolder, inComposite].every((node) =>
        table.holds(node),
      ),
      sameNode: cached.ident('mark_in_body') === inBody,
    }).toEqual({
      // The two unheld identifiers, the unheld comparison and its number.
      released: 4,
      size: [12, 8],
      unentered: {},
      keptAll: true,
      sameNode: true,
    });
  });

  it('enters an uncached node and a node of a table below, and stops at a node of a table above', () => {
    const store = q.table();
    const host = store.child();
    const constant = q.cached.ident('mark_process_constant');
    const inStore = store.cached.ident('mark_store_column');
    const underUncached = store.cached.ident('mark_under_uncached');
    const underHost = store.cached.ident('mark_under_host');
    const uncached = store.uncached.binary(underUncached, { equal: {} }, constant);
    const inHost = host.cached.binary(underHost, { equal: {} }, host.cached.number(918_273));
    const unheld = store.cached.ident('mark_store_unheld');
    const mark = new RecordingInternedMark(store);
    mark.value([inStore, uncached, inHost, constant]);
    const references = mark.references;
    // A second visit follows the references of the array and enters nothing.
    mark.value([inStore, uncached, inHost, constant]);
    expect({
      // The four roots, the two operands of each comparison.
      references,
      second: mark.references - references,
      released: store.release(mark),
      held: [inStore, underUncached, underHost, unheld].map((node) => store.holds(node)),
      hostKeepsItsNodes: host.size,
    }).toEqual({
      references: 8,
      second: 4,
      released: 1,
      held: [true, true, true, false],
      hostKeepsItsNodes: 2,
    });
  });

  it('keeps a syntax with its reading and releases a syntax that no owner holds', () => {
    const table = q.table();
    const kept = table.cached.syntax.expression('mark_kept_column + 1');
    table.cached.syntax.expression('mark_unheld_column + 1');
    const mark = table.mark();
    mark.value(new Holder(kept));
    const released = table.release(mark);
    expect({
      released,
      syntaxes: Array.from(table.syntaxes(), (syntax) => syntax.text),
      sameNode: table.cached.syntax.expression('mark_kept_column + 1') === kept,
    }).toEqual({
      released: 1,
      syntaxes: ['mark_kept_column + 1'],
      sameNode: true,
    });
  });

  it('keeps the node in the body of a leaf: a star qualifier, a window name and a parameter value', () => {
    const table = q.table();
    const { cached } = table;
    const qualifier = cached.unqualifiedIdentifier('mark_star_qualifier');
    const windowName = cached.unqualifiedIdentifier('mark_window_name');
    const inParameter = cached.ident('mark_in_parameter');
    const owners = [
      cached.selectStar(qualifier),
      cached.windowReference(windowName),
      table.uncached.param('value', [inParameter], 'string'),
    ];
    const result = release(table, owners);
    expect({
      ...result,
      held: [qualifier, windowName, inParameter].map((node) => table.holds(node)),
    }).toEqual({ released: 0, size: [5, 5], unentered: {}, held: [true, true, true] });
  });

  it('records the values that it cannot enter: a function, a promise, a weak collection and an instance of another class', () => {
    const table = q.table();
    const node = table.cached.ident('mark_opaque');
    const key = {};
    const owner = new OwnerNode([
      new Opaque(node),
      new Opaque(node),
      () => node,
      Promise.resolve(node),
      new WeakMap([[key, node]]),
      new WeakSet([node]),
      new WeakRef(node),
      new Date(0),
      /pattern/,
      new Uint8Array(1),
    ]);
    expect(release(table, owner)).toEqual({
      released: 1,
      size: [1, 0],
      unentered: { Opaque: 2, Function: 1, Promise: 1, WeakMap: 1, WeakSet: 1, WeakRef: 1 },
    });
  });

  it('releases with the latest mark of the table only', () => {
    const first = q.table();
    const second = q.table();
    const kept = first.cached.ident('mark_stale_kept');
    const stale = first.mark();
    stale.value(kept);
    const ofSecond = second.mark();
    const failures = [
      () => first.release(stale),
      () => first.unreached(stale),
      () => first.release(ofSecond),
    ].map((call) => {
      try {
        call();
        return null;
      } catch (error) {
        return StaleInternedMarkError.is(error);
      }
    });
    expect({
      failures,
      held: first.holds(kept),
      latest: [stale.latest, ofSecond.latest],
      ofItsTable: second.release(ofSecond),
    }).toEqual({ failures: [true, true, true], held: true, latest: [false, true], ofItsTable: 0 });
  });

  it('gives each mark another epoch, so an entry kept by one mark is released by the next', () => {
    const table = q.table();
    const first = table.cached.ident('mark_first');
    const second = table.cached.ident('mark_second');
    const afterFirst = release(table, first, second);
    const afterSecond = release(table, second);
    expect({
      afterFirst: afterFirst.released,
      afterSecond: afterSecond.released,
      held: [first, second].map((node) => table.holds(node)),
      rebuilt: table.cached.ident('mark_first') === first,
    }).toEqual({
      afterFirst: 0,
      afterSecond: 1,
      held: [false, true],
      // A released node stays usable; an equal body stores a new node.
      rebuilt: false,
    });
  });

  it('keeps the entries that a typed mark passes, without a walk of the other fields', () => {
    const table = q.table();
    const { cached } = table;
    const node = cached.ident('mark_typed_node');
    const listed = cached.ident('mark_typed_listed');
    cached.ident('mark_typed_unheld');
    const holder = new TypedHolder(
      { sample: { node, name: 'with_list', list: [listed] } },
      { sample: { node, name: 'without_list' } },
      { named: 'no_sample' },
    );
    expect({
      ...release(table, holder),
      kept: [node, listed].map((entry) => table.holds(entry)),
    }).toEqual({ released: 1, size: [3, 2], unentered: {}, kept: [true, true] });
  });

  it('compiles a typed mark only when its table lists the fields of the type', () => {
    const sample: Sample = { node: q.uncached.ident('mark_typed_fields'), name: 'sample' };
    // @ts-expect-error The table does not list `list`.
    const incomplete = (fields: MarkedFields<Sample, { node: 'mark'; name: 'skip' }>) => fields;
    const stale = (fields: MarkedFields<Sample, SampleMarks & { gone: 'skip' }>) => fields;
    // @ts-expect-error The table does not list `named`.
    const variant = (fields: MarkedVariants<Variant, { sample: 'mark' }>) => fields;
    // @ts-expect-error A table with a field that the type lacks gives `never`.
    stale(sample);
    expect([incomplete(sample), variant({ named: 'name' })]).toEqual([sample, { named: 'name' }]);
  });

  it('reports a released entry that an object the mark did not enter still holds', async () => {
    const table = q.table();
    const unmarked = new Opaque(table.cached.ident('mark_held_by_opaque'));
    table.cached.ident('mark_held_by_nothing');
    const heldEntries = await releasedEntriesHeld(
      table,
      () => {
        table.release(table.mark());
      },
      collectGarbage,
    );
    expect({
      held: heldEntries.map((entry) => entry === unmarked.node),
      size: table.size,
    }).toEqual({ held: [true], size: 0 });
  });
});
