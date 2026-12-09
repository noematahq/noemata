import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q } from '../query_node.ts';
import type { DefinitionScope, InlinedDefinition } from './expand_definitions.ts';
import { DefinitionExpander } from './expand_definitions.ts';
import { structuralDialect } from './test_dialect.ts';

const equal = { equal: {} };
const or = { or: {} };

/** `Bound` compares `a` to a parameter, and `Plain` compares `b` to a literal. */
const SCOPE: DefinitionScope = new Map([
  [
    'Bound',
    { body: q.uncached.binary(q.uncached.ident('a'), equal, q.uncached.param('p', 1, 'uint32')) },
  ],
  ['Plain', { body: q.uncached.binary(q.uncached.ident('b'), equal, q.uncached.number(2)) }],
]);

/** Whether the expansion inlined a value, and whether it was refused. */
function summary({ expanded, inlined }: InlinedDefinition) {
  return { inlined, refused: 'refused' in expanded };
}

describe('DefinitionExpander.expandInlining', () => {
  it('reports an expansion that inlines a bound value, also through a scalar it expanded before', () => {
    const expander = new DefinitionExpander(SCOPE, structuralDialect, {
      parameters: { inline: () => q.uncached.number(1) },
      build: testInterning.cached,
    });
    expect({
      plain: summary(expander.expandInlining(q.uncached.ident('Plain'))),
      bound: summary(expander.expandInlining(q.uncached.ident('Bound'))),
      reused: summary(
        expander.expandInlining(
          q.uncached.binary(q.uncached.ident('Plain'), or, q.uncached.ident('Bound')),
        ),
      ),
      after: summary(expander.expandInlining(q.uncached.ident('Plain'))),
    }).toEqual({
      plain: { inlined: false, refused: false },
      bound: { inlined: true, refused: false },
      reused: { inlined: true, refused: false },
      after: { inlined: false, refused: false },
    });
  });

  it('reports a refusal for a missing value as inlined, and kept parameters as not inlined', () => {
    const missing = new DefinitionExpander(SCOPE, structuralDialect, {
      parameters: { inline: () => undefined },
      build: testInterning.cached,
    });
    const kept = new DefinitionExpander(SCOPE, structuralDialect, {
      parameters: 'keep',
      build: testInterning.cached,
    });
    expect({
      missing: summary(missing.expandInlining(q.uncached.ident('Bound'))),
      kept: summary(kept.expandInlining(q.uncached.ident('Bound'))),
    }).toEqual({
      missing: { inlined: true, refused: true },
      kept: { inlined: false, refused: false },
    });
  });
});
