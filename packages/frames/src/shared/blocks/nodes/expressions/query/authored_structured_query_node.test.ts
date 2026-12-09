import { expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { disableNodeAccounting, enableNodeAccounting } from '@noemata/sql/node_accounting.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import { firstRowQuery } from '../../blocks/kv/kv_reducer.ts';
import { identityQuery } from '../../blocks/pagination/use_paged_query.ts';
import { asExpression } from '../../expressible.ts';
import { MergedDocument } from '../../../../document/merged_document.ts';
import {
  authoredQueryNode,
  definitionQueryNode,
  type AuthoredStructuredQueryNode,
} from './authored_structured_query_node.ts';
import { planPairedQueryRuns } from './paired_query_runs.ts';
import { queryDefinitionWalk } from './query_definition_lowering.ts';

const ambient = { timezone: 'UTC', roundTimerange: false } as const;

/** The query and query definition nodes constructed while `build` runs. */
function constructions(build: () => unknown): string {
  const accounting = enableNodeAccounting();
  try {
    build();
    const counts = { structured_query: 0, query_definition: 0 };
    for (const { kind, constructions } of accounting.report().totals) {
      if (kind === 'structured_query' || kind === 'query_definition') {
        counts[kind] += constructions;
      }
    }
    return `queries=${counts.structured_query} definitions=${counts.query_definition}`;
  } finally {
    disableNodeAccounting();
  }
}

test('a query that no document defines constructs its node and no definition', () => {
  const relation = { from: expr('@expr/state', 'rows'), select: 'a' };
  const substituted = authoredQueryNode('@expr/query', relation);
  const relations = new Map([
    [
      [...substituted.walk.fromBindingIds][0]!,
      { table_function: { name: 'merge', arguments: ["'events'"] } },
    ],
  ]);
  const paired = {
    from: 'spans',
    select: { Latency: 'avg(Duration)' },
    resolution: 'none' as const,
  };
  const background = { timerange: { transform: { shift: 'previous_period' as const } } };
  const steps = planPairedQueryRuns(paired, background, false).length;
  expect({
    query: constructions(() => authoredQueryNode('@expr/query', { from: 'spans', select: 'a' })),
    groupingSet: constructions(() =>
      authoredQueryNode('@expr/grouping_set', { from: 'sets', set: 'a' }),
    ),
    listedTable: constructions(() => authoredQueryNode('@expr/from_workflows', { limit: 1 })),
    substituted: constructions(() => substituted.withFromRelations(relations)),
    pairedSteps: constructions(() => planPairedQueryRuns(paired, background, false)),
    blockOverName: constructions(() => firstRowQuery({ query: 'spans' })),
    blockOverRelation: constructions(() =>
      identityQuery({ query: 'spans' }, asExpression(undefined), false),
    ),
    blockOverShape: constructions(() => firstRowQuery(expr('@expr/state', 'rows'))),
  }).toEqual({
    query: 'queries=1 definitions=0',
    groupingSet: 'queries=1 definitions=0',
    listedTable: 'queries=1 definitions=0',
    substituted: 'queries=1 definitions=0',
    pairedSteps: `queries=${steps} definitions=0`,
    blockOverName: 'queries=1 definitions=0',
    blockOverRelation: 'queries=1 definitions=0',
    blockOverShape: 'queries=1 definitions=0',
  });
});

test('a substituted query keeps its own walk and lowerings', () => {
  const page = MergedDocument.fromText(
    pageDocumentKind,
    JSON.stringify({
      page: {
        '@block/text': {
          value: { '@expr/query': { from: { '@expr/state': 'rows' }, select: 'a' } },
        },
      },
    }),
    { path: '@frames/services/index.page.json', cached: testInterning.cached },
  );
  const fragment = page.getFragment('/page/@block~1text/value') as { '@expr/query': object };
  const definition = page.definitionNode.query('@expr/query', fragment['@expr/query'])!;
  const defined = definitionQueryNode(definition);
  const relations = new Map([
    [
      [...defined.walk.fromBindingIds][0]!,
      { table_function: { name: 'merge', arguments: ["'events'"] } },
    ],
  ]);
  const prepared = (query: AuthoredStructuredQueryNode) => {
    const { node } = query.lower(query.walk.reconstruct([]), ambient, testDialect);
    return QueryInvocationNode.is(node) ? node.prepared : node;
  };
  const substituted = defined.withFromRelations(relations);
  expect({
    definedBody: defined.body === fragment,
    definedWalk: defined.walk === queryDefinitionWalk(definition),
    substitutedWalk: substituted.walk === queryDefinitionWalk(definition),
    substitutedFrom: (substituted.body as { '@expr/query': { from: unknown } })['@expr/query'].from,
    lowersTwice: prepared(substituted) === prepared(substituted),
  }).toEqual({
    definedBody: true,
    definedWalk: true,
    substitutedWalk: false,
    substitutedFrom: { table_function: { name: 'merge', arguments: ["'events'"] } },
    lowersTwice: true,
  });
});
