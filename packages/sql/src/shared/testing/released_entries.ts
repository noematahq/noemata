import type { InternedQueryNode, QueryInterningTable } from '../query_interning_table.ts';
import type { QuerySyntax } from '../query_syntax.ts';

/** A node or a syntax that an interning table holds. */
export type InternedEntry = InternedQueryNode | QuerySyntax;

/**
 * Runs `release`, which releases entries of `table`, and returns the released
 * entries that an object still holds once `collect` has run a full garbage
 * collection. The garbage collector follows every reference of the process,
 * so the list is empty only when no owner, and nothing else, holds a released
 * entry. Call it while no computation that builds query nodes is in flight.
 *
 * A released entry that only another released entry holds is collected with
 * its holder, so each returned entry leads to a live holder that the mark of
 * the release did not enter.
 */
export async function releasedEntriesHeld(
  table: QueryInterningTable,
  release: () => void | Promise<void>,
  collect: () => Promise<void>,
): Promise<InternedEntry[]> {
  const before = weakEntries(table);
  await release();
  await collect();
  const held: InternedEntry[] = [];
  for (const reference of before) {
    const entry = reference.deref();
    if (entry !== undefined && !table.holds(entry)) {
      held.push(entry);
    }
  }
  return held;
}

/** A weak reference to each entry of `table`. A function, so that no frame keeps an entry after it returned. */
function weakEntries(table: QueryInterningTable): WeakRef<InternedEntry>[] {
  const references: WeakRef<InternedEntry>[] = [];
  for (const node of table.nodes()) {
    references.push(new WeakRef(node));
  }
  for (const syntax of table.syntaxes()) {
    references.push(new WeakRef(syntax));
  }
  return references;
}
