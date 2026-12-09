import { afterEach, describe, expect, test } from 'vitest';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  NodeAccounting,
} from '@noemata/sql/node_accounting.ts';
import { q } from '@noemata/sql/query_node.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { ResolvedDetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { parameterizedViewOf, type ScalarFixture } from '../../testing/view_fixtures.ts';
import { alertLevelsNode, type AlertLevelsNode } from './alert_levels_node.ts';
import { detectionInstanceNode } from './detection_instance_node.ts';
import { thresholdDetectionNode } from './detection_node.ts';
import { thresholdParts } from './detection_parts.ts';

/** Records every invocation node that a build constructs. */
class InvocationCensus extends NodeAccounting {
  invocations: QueryNodeBase<string, unknown>[] = [];

  override recordNode(node: QueryNodeBase<string, unknown>): void {
    if (QueryInvocationNode.is(node)) {
      this.invocations.push(node);
    }
  }

  /** The invocations constructed since the last call. */
  take(): QueryNodeBase<string, unknown>[] {
    const taken = this.invocations;
    this.invocations = [];
    return taken;
  }
}

const view = parameterizedViewOf({
  hook_executions: {
    table: 'events',
    scalars: new Map<string, ScalarFixture>([
      ['HookName', { title: 'HookName', expression: "Attributes['hook_name']" }],
      ['HookDurationMs', { title: 'HookDurationMs', expression: 'toFloat64(Duration)' }],
      [
        'HookDurationP95',
        { title: 'HookDurationP95', expression: 'quantileOrNull(0.95)(HookDurationMs)' },
      ],
    ]),
  },
});

/** The authored structure the workflows share. */
const AUTHORED = {
  from: 'hook_executions',
  group_by: 'HookName',
  value: 'HookDurationP95',
  require: 'count() >= 20',
} as const satisfies Partial<ResolvedDetectionThreshold>;

afterEach(() => {
  disableNodeAccounting();
});

describe('the flag items of authored level predicates', () => {
  test('intern the default leave item of a level without an authored leave', () => {
    using store = q.table();
    const levels = () =>
      alertLevelsNode(store.cached, {
        levels: { critical: 'errors > 10', warning: { enter: 'errors > 5', leave: 'errors < 2' } },
      });
    const [first, second] = [levels(), levels()];
    const leave = (node: AlertLevelsNode) => node.levels[0]!.leave;
    expect({
      invocation: QueryInvocationNode.is(leave(first)),
      interned: QueryNodeBase.internedLevel(leave(first)) > 0,
      shared: leave(first) === leave(second),
    }).toEqual({ invocation: true, interned: true, shared: true });
  });
});

describe('invocations of threshold workflows with equal authored structure', () => {
  test('share the definition-level invocations and build only their configuration', () => {
    using store = q.table();
    const build = store.cached;
    const census = enableNodeAccounting(new InvocationCensus()) as InvocationCensus;
    /** A kept threshold instance of `alert` over the store's cached builders. */
    const workflow = (alert: NonNullable<ResolvedDetectionThreshold['alert']>) => {
      const detection: ResolvedDetectionThreshold = { ...AUTHORED, alert };
      const node = thresholdDetectionNode(build, detection);
      return detectionInstanceNode(
        build,
        node,
        { threshold: detection },
        { threshold: thresholdParts(build, detection, node) },
        { dialect: testDialect, view, observedRoute: null, stepIndex: 0 },
        true,
      );
    };
    const FIRST = { levels: { critical: { above: 5000 } }, limit: 10 } as const;
    workflow(FIRST);
    const firstBuilt = census.take();
    const second = workflow({
      levels: { warning: { enter: { above: -2.5 }, leave: { below: -3 } } },
      for: 3,
      limit: 20,
    });
    const secondBuilt = census.take();
    workflow(FIRST);
    const repeatBuilt = census.take();
    disableNodeAccounting();
    const mark = store.mark();
    mark.node(second);
    const held = (nodes: readonly QueryNodeBase<string, unknown>[]) =>
      nodes.filter((node) => QueryNodeBase.markedIn(node, mark)).length;
    const interned = (nodes: readonly QueryNodeBase<string, unknown>[]) =>
      nodes.filter((node) => QueryNodeBase.internedLevel(node) > 0);
    const uncached = (nodes: readonly QueryNodeBase<string, unknown>[]) =>
      nodes.filter((node) => QueryNodeBase.internedLevel(node) === 0);
    expect({
      first: { interned: interned(firstBuilt).length, uncached: uncached(firstBuilt).length },
      second: {
        // The invocations of the first workflow that the second one holds:
        // the admission's condition distance, the transition, whose gate
        // thresholds and limit are parameters, the state and output
        // projections, and the record and settled emit statements.
        shared: held(interned(firstBuilt)),
        // The two flag items of the level the second workflow configures,
        // and the evaluation, which holds the flag items.
        interned: held(interned(secondBuilt)),
        uncached: held(uncached(secondBuilt)),
      },
      // A workflow with the first one's configuration builds no invocation.
      repeat: repeatBuilt.length,
    }).toEqual({
      first: { interned: 9, uncached: 0 },
      second: { shared: 6, interned: 3, uncached: 0 },
      repeat: 0,
    });
  });

  test('whose levels are plain comparators share every invocation', () => {
    using store = q.table();
    const build = store.cached;
    const census = enableNodeAccounting(new InvocationCensus()) as InvocationCensus;
    const { require: _require, ...plain } = AUTHORED;
    const workflow = (alert: NonNullable<ResolvedDetectionThreshold['alert']>) => {
      const detection: ResolvedDetectionThreshold = { ...plain, alert };
      const node = thresholdDetectionNode(build, detection);
      return detectionInstanceNode(
        build,
        node,
        { threshold: detection },
        { threshold: thresholdParts(build, detection, node) },
        { dialect: testDialect, view, observedRoute: null, stepIndex: 0 },
        true,
      );
    };
    workflow({ levels: { critical: { above: 5000 } }, limit: 10 });
    const firstBuilt = census.take();
    const second = workflow({
      levels: { warning: { between: [-2.5, 3] }, info: { below: 0.5 } },
      for: 3,
      limit: 20,
    });
    const secondBuilt = census.take();
    disableNodeAccounting();
    const mark = store.mark();
    mark.node(second);
    const held = (nodes: readonly QueryNodeBase<string, unknown>[]) =>
      nodes.filter((node) => QueryNodeBase.markedIn(node, mark)).length;
    expect({
      first: firstBuilt.length,
      // The evaluation, the admission's condition distance, the transition,
      // whose gate thresholds and limit are parameters, the state and output
      // projections, and the record and settled emit statements.
      shared: held(firstBuilt),
      built: held(secondBuilt),
    }).toEqual({ first: 7, shared: 7, built: 0 });
  });
});
