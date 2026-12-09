import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { parameterizedViewOf } from '../../testing/view_fixtures.ts';
import type { TableFixture } from '../../testing/view_fixtures.ts';
import type { ParameterizedViewNode } from './parameterized_view_node.ts';
import { collapseToAncestors, collapseToDescendants } from './collapse_derived_tables.ts';

interface TableSpec {
  parent: string | null;
  scalars?: Record<string, string>;
  timestamp?: string;
}

/**
 * A view whose tables are `alias -> parent` (a root maps to `null`). Each
 * table's `ancestors` entry is the transitive chain, as a view node records
 * it once it has proved the lineage.
 */
function viewOf(chains: Record<string, string | null | TableSpec>): ParameterizedViewNode {
  const specs = new Map<string, TableSpec>(
    Object.entries(chains).map(([alias, entry]) => [
      alias,
      entry === null || typeof entry === 'string' ? { parent: entry } : entry,
    ]),
  );
  const chainOf = (alias: string): string[] => {
    const chain: string[] = [];
    let current = specs.get(alias)?.parent ?? null;
    while (current !== null) {
      chain.push(current);
      current = specs.get(current)?.parent ?? null;
    }
    return chain;
  };

  const tables = new Map<string, TableFixture>();
  const ancestors = new Map<string, readonly string[]>();
  for (const [alias, spec] of specs) {
    const chain = chainOf(alias);
    if (chain.length > 0) {
      ancestors.set(alias, chain);
    }
    tables.set(alias, {
      table: 'otel_logs',
      scalars: new Map(
        Object.entries(spec.scalars ?? {}).map(([name, expression]) => [
          name,
          { title: name, expression },
        ]),
      ),
      ...(spec.timestamp !== undefined
        ? { timestamp: q.uncached.syntax.expression(spec.timestamp) }
        : {}),
    });
  }
  return parameterizedViewOf(tables, { ancestors });
}

/** `logs` → `events` → {`api_requests`, `compactions`}, plus an unrelated root. */
const view = viewOf({
  logs: null,
  events: 'logs',
  api_requests: 'events',
  compactions: 'events',
  metrics: null,
});

describe('collapseToAncestors', () => {
  it('keeps only the shallowest alias of a chain', () => {
    expect(collapseToAncestors(view, ['logs', 'events', 'api_requests'])).toEqual(['logs']);
  });

  it('keeps a descendant when its ancestors are absent', () => {
    expect(collapseToAncestors(view, ['api_requests', 'compactions'])).toEqual([
      'api_requests',
      'compactions',
    ]);
  });

  it('collapses across a skipped generation', () => {
    // `events` is absent from the lookup, but `logs` is still on the chain.
    expect(collapseToAncestors(view, ['logs', 'api_requests'])).toEqual(['logs']);
  });

  it('leaves unrelated roots alone', () => {
    expect(collapseToAncestors(view, ['logs', 'events', 'metrics'])).toEqual(['logs', 'metrics']);
  });

  it('passes through aliases the view does not describe', () => {
    expect(collapseToAncestors(view, ['events', 'some_cte'])).toEqual(['events', 'some_cte']);
  });

  it('never empties a non-empty input', () => {
    expect(collapseToAncestors(view, ['api_requests'])).toEqual(['api_requests']);
  });

  it('does not collapse onto an ancestor bucketing on a different timestamp', () => {
    // A value lookup bounds its scan by the alias's timestamp, so substituting
    // `spans` would select a different window than the caller asked about.
    const retimed = viewOf({
      spans: { parent: null, timestamp: 'Timestamp' },
      completed: { parent: 'spans', timestamp: 'EndTime' },
    });
    expect(collapseToAncestors(retimed, ['spans', 'completed'])).toEqual(['spans', 'completed']);
  });

  it('collapses onto an ancestor sharing the timestamp', () => {
    const bounded = viewOf({
      logs: { parent: null, timestamp: 'Timestamp' },
      events: { parent: 'logs', timestamp: 'Timestamp' },
    });
    expect(collapseToAncestors(bounded, ['logs', 'events'])).toEqual(['logs']);
  });
});

describe('collapseToDescendants', () => {
  it('keeps only the deepest alias of a chain', () => {
    expect(collapseToDescendants(view, ['logs', 'events', 'api_requests'])).toEqual([
      'api_requests',
    ]);
  });

  it('keeps every leaf when a chain forks', () => {
    expect(collapseToDescendants(view, ['logs', 'events', 'api_requests', 'compactions'])).toEqual([
      'api_requests',
      'compactions',
    ]);
  });

  it('leaves unrelated roots alone', () => {
    expect(collapseToDescendants(view, ['logs', 'events', 'metrics'])).toEqual([
      'events',
      'metrics',
    ]);
  });

  it('is a no-op on a view with no derivations', () => {
    const flat = viewOf({ logs: null, metrics: null });
    expect(collapseToDescendants(flat, ['logs', 'metrics'])).toEqual(['logs', 'metrics']);
  });

  it('ignores a differing timestamp, which cannot affect a DESCRIBE', () => {
    const retimed = viewOf({
      spans: { parent: null, timestamp: 'Timestamp' },
      completed: { parent: 'spans', timestamp: 'EndTime' },
    });
    expect(collapseToDescendants(retimed, ['spans', 'completed'])).toEqual(['completed']);
  });
});
