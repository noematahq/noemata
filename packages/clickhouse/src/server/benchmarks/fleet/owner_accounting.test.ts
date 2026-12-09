import { afterEach, describe, expect, it } from 'vitest';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { InstanceStatement } from '@noemata/frames/shared/db/instance_statement.ts';
import { ViewCompiler } from '@noemata/frames/shared/db/view_compiler.ts';
import {
  TEST_COMPILER_DRIVER,
  discovered,
  unroutedInstance,
} from '@noemata/frames/shared/testing/compile_view.ts';
import { createPreparingMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { buildView, tableBinding } from '@noemata/frames/shared/testing/view_fixtures.ts';
import { disableNodeAccounting, enableNodeAccounting } from '@noemata/sql/node_accounting.ts';
import { q } from '@noemata/sql/query_node.ts';
import { OwnerAccounting } from './owner_accounting.ts';

afterEach(() => disableNodeAccounting());

describe('OwnerAccounting', () => {
  it('counts the acquisitions, roots, and owners of the nodes each bracket interns', async () => {
    const accounting = new OwnerAccounting({ workflow: 2, file: 0, view: 0 });
    enableNodeAccounting(accounting);
    await accounting.within('workflow', 0, () =>
      Promise.resolve(q.cached.call('owner_accounting_call', [q.cached.ident('owner_accounting')])),
    );
    await accounting.within('workflow', 1, () => {
      q.cached.ident('owner_accounting');
      return Promise.resolve(q.uncached.ident('owner_accounting'));
    });
    accounting.phase('occurrence 1');
    disableNodeAccounting();
    const { phases, classes } = accounting.owners();
    expect({
      lookups: phases[0]!.lookups,
      caches: phases[0]!.caches
        .map(({ label, inserted, evicted }) => ({ label, inserted, evicted }))
        .sort((a, b) => a.label.localeCompare(b.label)),
      brackets: phases[0]!.brackets,
      classes: classes.map(({ label, nodes, pairs, workflows }) => ({
        label,
        nodes,
        pairs: pairs.workflow,
        workflows,
      })),
    }).toEqual({
      lookups: [
        { source: 'intern', outcome: 'miss', lookups: 1 },
        { source: 'probe', outcome: 'hit', lookups: 1 },
        { source: 'text', outcome: 'hit', lookups: 1 },
        { source: 'text', outcome: 'miss', lookups: 1 },
      ],
      caches: [
        { label: 'QueryFunctionCallNode', inserted: 1, evicted: 0 },
        { label: 'QueryUnqualifiedIdentifierNode by text', inserted: 1, evicted: 0 },
      ],
      // The first bracket holds the call, which holds the identifier; the second holds the identifier.
      brackets: {
        kind: 'workflow',
        brackets: 2,
        acquisitions: 3,
        distinct: 3,
        roots: 2,
        probeHits: 1,
        maxAcquisitions: 2,
      },
      classes: [
        {
          label: 'all classes',
          nodes: 2,
          pairs: 3,
          workflows: { none: 0, one: 1, few: 0, many: 0, all: 1 },
        },
        {
          label: 'QueryFunctionCallNode',
          nodes: 1,
          pairs: 1,
          workflows: { none: 0, one: 1, few: 0, many: 0, all: 0 },
        },
        {
          label: 'QueryUnqualifiedIdentifierNode',
          nodes: 1,
          pairs: 2,
          workflows: { none: 0, one: 0, few: 0, many: 0, all: 1 },
        },
      ],
    });
  });

  it('counts a prepared statement that replaces the prepared statement of another view instance', () => {
    const view = buildView({
      tables: {
        spans: tableBinding({ scalars: { Model: "Attributes['model']" }, timestamp: 'Timestamp' }),
      },
    });
    const statement = q.template(
      'select',
      { context: 'context', limit: 'number' },
      ({ context: level, limit }, tq) =>
        tq.select({
          items: [tq.selectItem(tq.ident('Model'))],
          from: tq.select({
            items: [tq.selectItem(tq.ident('Model'))],
            from: tq.ident('ext'),
            context: level,
          }),
          fetch: { count: limit },
        }),
    );
    const at = (start: number): DBQueryContext => {
      const root = { timerange: { start, end: start + 60_000 } };
      return { ...root, levels: [root] };
    };
    const compiler = new ViewCompiler(
      TEST_COMPILER_DRIVER,
      discovered(() => undefined),
    );
    const first = unroutedInstance(view);
    const second = unroutedInstance(view);
    const engine = createPreparingMockDBEngine(compiler);
    const bound = () => statement.bind({ context: { level: 0 }, limit: q.uncached.number(5) });
    const node = new InstanceStatement(bound());
    const accounting = new OwnerAccounting({ workflow: 1, file: 0, view: 0 });
    enableNodeAccounting(accounting);
    node.plan(engine, first, at(0), {});
    node.plan(engine, first, at(60_000), {});
    node.plan(engine, second, at(0), {});
    accounting.phase('occurrence 1');
    node.plan(engine, first, at(0), {});
    // A statement that the run built is compiled and not kept.
    compiler.compileStatement(first, bound(), at(0));
    accounting.phase('occurrence 2');
    disableNodeAccounting();
    const { phases, statementNodes, invocationsByViewInstances } = accounting.owners();
    expect({
      statements: phases.map((phase) => phase.statements),
      statementNodes,
      invocationsByViewInstances,
    }).toEqual({
      statements: [
        {
          invocations: 3,
          instanceStatements: 3,
          replayed: 1,
          compiled: 2,
          inline: 0,
          newNodes: 3,
          kept: 2,
          keptOnNewNodes: 2,
          replacedInstance: 1,
          droppedSameInstance: 0,
        },
        {
          invocations: 2,
          instanceStatements: 1,
          replayed: 0,
          compiled: 2,
          inline: 0,
          newNodes: 1,
          kept: 1,
          keptOnNewNodes: 0,
          replacedInstance: 1,
          droppedSameInstance: 0,
        },
      ],
      statementNodes: { all: 2, invocations: 2 },
      invocationsByViewInstances: { one: 0, more: 1 },
    });
  });
});
