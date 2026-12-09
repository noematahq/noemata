import type { SnapshotNode } from '../../runtime/snapshot.ts';

export interface SerializeSnapshotOptions {
  /**
   * Include each node's engine id. Defaults to true; pass `false` to assert on
   * structure alone.
   */
  id?: boolean;
}

/**
 * Strips internal testing metadata and formats a snapshot node into
 * a clean, deterministic object suitable for `toMatchInlineSnapshot()`
 * or `.toEqual()`.
 */
export function serializeSnapshot(
  node: SnapshotNode | null,
  options: SerializeSnapshotOptions = {},
): unknown {
  if (!node) {
    return null;
  }
  const { debug: _debug, id, ...rest } = node;
  const serialized = options.id === false ? rest : { id, ...rest };

  if (rest.props && 'children' in rest.props && rest.props.children) {
    return {
      ...serialized,
      props: { ...rest.props, children: serializeChildren(rest.props.children, options) },
    };
  }

  return serialized;
}

/** Serialize a resolved children structure, keeping its array / record shape. */
function serializeChildren(value: unknown, options: SerializeSnapshotOptions): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => serializeChildren(item, options));
  }
  if (value !== null && typeof value === 'object') {
    return 'type' in value
      ? serializeSnapshot(value as SnapshotNode, options)
      : Object.fromEntries(
          Object.entries(value).map(([key, nested]) => [key, serializeChildren(nested, options)]),
        );
  }
  return value;
}
