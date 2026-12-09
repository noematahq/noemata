import { escapePointerSegment } from '@noemata/cwd/json';

/**
 * The base document's value and node at one position of a merge. A builder
 * keeps the node, or a part of it, where the merged value holds the base's
 * value: the same object, or an equal string or boolean.
 */
export interface MergeBase<N> {
  /** The authored object of the base document at the position. */
  readonly value: Record<string, unknown>;
  /** The node the base document built for {@link value}. */
  readonly node: N;
}

/**
 * Builds the node of the entry `name` at `pointer`, or returns `undefined` for
 * an entry without a node. A document parses before schema validation, so the
 * entry is read as authored. `inherited` and `baseEntry` are the node and the
 * value of the same name in the base document of a merge, and `undefined`
 * where the base has none.
 */
export type EntryNodeBuilder<N> = (
  name: string,
  pointer: string,
  entry: unknown,
  inherited: N | undefined,
  baseEntry: unknown,
) => N | undefined;

/**
 * The node of each entry of the map `entries` at `pointer`, by name and in
 * entry order: the base's node of an entry whose value is the base's value,
 * and the node `build` returns for any other entry.
 */
export function entryNodes<N>(
  entries: Record<string, unknown>,
  pointer: string,
  build: EntryNodeBuilder<N>,
  base: MergeBase<ReadonlyMap<string, N>> | undefined,
): Map<string, N> {
  const nodes = new Map<string, N>();
  for (const [name, entry] of Object.entries(entries)) {
    const inherited = base?.node.get(name);
    const baseEntry = base?.value[name];
    const node =
      inherited !== undefined && entry === baseEntry
        ? inherited
        : build(name, `${pointer}/${escapePointerSegment(name)}`, entry, inherited, baseEntry);
    if (node !== undefined) {
      nodes.set(name, node);
    }
  }
  return nodes;
}
