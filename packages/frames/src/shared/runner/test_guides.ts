import { describeError } from '@noemata/std/error.ts';
import { mapConcurrent } from '@noemata/std/map_concurrent.ts';
import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { firstValueWithAbort } from '../blocks/util/first_value_with_abort.ts';
import { createBlockRegistry } from '../blocks/registry/create_block_registry.ts';
import { createExpressionRegistry } from '../blocks/registry/create_expression_registry.ts';
import type { DBEngine } from '../db/db_engine.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import type { FrameRouteParams } from '../db/frame_route_params.ts';
import type { FrameStore } from '../store/frame_store.ts';
import { ViewLookupHost } from '../store/view_lookup_host.ts';
import { resolveFrameLinkTarget } from '../store/link_target.ts';
import { encodeFrameIdSegments } from '../store/frame_id.ts';
import { splitBoundParams } from '../store/route_trie.ts';
import type { WorkflowEntry } from '../workflows/workflow_entry.ts';
import {
  resolveObservedRoute,
  resolvedDetectionBase,
  type ObservedRoute,
} from '../workflows/detection/observed_route.ts';
import { collectFrameTestReport } from './collect_frame_test_report.ts';
import { resolveRenderWindow } from './render_window.ts';
import { renderTestState, type RenderTestResult } from './render_test_state.ts';
import type {
  FrameStateDetail,
  FrameTestEvent,
  FrameTestOutcome,
  FrameTestReport,
} from './test_frames.ts';
import { testWindows, type TestWindows } from './test_window.ts';

/** Core template that renders a workflow guide in detection-page context. */
const GUIDE_VIEW_TEMPLATE = '@frames/@core/workflows.templates.json#/block/guide_view';

/** Outcome label for the guide render on the workflow page. */
const GUIDE_WORKFLOW_LABEL = 'guide on workflow page';

/** Outcome label for the guide render on the latest instance page. */
const GUIDE_INSTANCE_LABEL = 'guide on instance page';

/** Route segments below a workflow page route that name one of its instance pages. */
const INSTANCE_ROUTE_SUFFIX = 'instances/{InstanceKey}';

export interface TestGuidesOptions {
  frameStore: FrameStore;
  dbEngine: DBEngine;
  /** Workspace paths of workflows to test; absent, tests every workflow with a guide. */
  only?: ReadonlySet<string>;
  /** See `TestFramesOptions.maxWindowMs`. */
  maxWindowMs: number;
  /** Per-render settle budget. */
  timeoutMs?: number;
  /** See `RunFrameOptions.roundTimerange`. */
  roundTimerange: boolean;
  /** See `RunFrameOptions.triggers`. */
  triggers: boolean;
  /** See `TestFramesOptions.concurrency`. */
  concurrency?: number;
  /** Cancels instance lookups. {@link timeoutMs} bounds each render. */
  signal: AbortSignal;
  /** Progress reporter, called as each guide state starts and finishes. */
  onEvent?: (event: FrameTestEvent) => void;
}

/** Instance data passed to a guide rendered on an instance page. */
interface GuideInstance {
  instanceKey: string;
  /** Frame ID that the record describes, or empty when it describes the workflow's frame. */
  subject: string;
  /** Route of the frame the record describes, or empty for a record that describes none. */
  observedRoute: string;
  /** Whether the record was observed under a route the detection no longer observes. */
  stale: boolean;
}

/** Route and parameters used to render a guide. */
interface GuideRoute {
  /** Route whose `{Name}` segments `params` binds. */
  routeId: string;
  params: FrameRouteParams;
}

/** Result of rendering one guide state, or the reason the state was skipped. */
type GuideState =
  { rendered: { result: RenderTestResult; detail: FrameStateDetail } } | { skipped: string };

/**
 * Renders each selected workflow guide against the live backend on its workflow
 * page route and on the latest detection record's instance page route. The
 * instance render is skipped when neither the capped nor full route window has
 * a detection record. Outcomes use the workflow ref as `target`.
 */
export async function testGuides(options: TestGuidesOptions): Promise<FrameTestReport> {
  return collectFrameTestReport(options.concurrency ?? 1, () => renderGuideStates(options));
}

/** Renders the workflow and instance states of each selected guide. */
async function renderGuideStates(options: TestGuidesOptions): Promise<FrameTestOutcome[]> {
  const { frameStore, dbEngine, only, maxWindowMs, signal, onEvent, concurrency = 1 } = options;
  const { entries } = await frameStore.listWorkflows();
  const selected = entries.filter(
    (entry) => entry.resolved.definition.guide !== undefined && (!only || only.has(entry.path)),
  );
  const registries = {
    reducer: createBlockRegistry(),
    compiler: createExpressionRegistry(),
  };
  // Use one reference time for every route window in this run.
  const now = Date.now();
  const total = selected.length * 2;
  let started = 0;

  // Windows are keyed by the bound frame, so workflows that share a host
  // resolve its settings once and each host's own settings apply.
  const windowsByRoute = new Map<string, Promise<TestWindows>>();
  const routeWindows = (route: GuideRoute): Promise<TestWindows> => {
    const instanceId = frameIdOf(route);
    let windows = windowsByRoute.get(instanceId);
    if (windows === undefined) {
      windows = frameStore.resolveRoutePlan(instanceId).then((plan) =>
        testWindows(
          resolveRenderWindow({
            window: undefined,
            url: undefined,
            defaultTimerange: plan.settings.default_timerange,
            now,
          }),
          maxWindowMs,
        ),
      );
      windowsByRoute.set(instanceId, windows);
    }
    return windows;
  };

  /** Reports one guide state as an outcome; a thrown error becomes a failed outcome. */
  const runState = async (
    entry: WorkflowEntry,
    label: string,
    state: () => Promise<GuideState>,
  ): Promise<FrameTestOutcome> => {
    started += 1;
    const progress = { target: entry.ref, label, index: started, total };
    onEvent?.({ started: progress });
    const unrendered = { target: entry.ref, label, settled: false, pendingNodes: [] };
    let outcome: FrameTestOutcome;
    let detail = EMPTY_DETAIL;
    try {
      const result = await state();
      if ('skipped' in result) {
        outcome = { ...unrendered, skipped: result.skipped, errors: [] };
      } else {
        outcome = { target: entry.ref, label, ...result.rendered.result };
        detail = result.rendered.detail;
      }
    } catch (error) {
      outcome = { ...unrendered, errors: [{ message: describeError(error) }] };
    }
    onEvent?.({ finished: { ...progress, outcome, detail } });
    return outcome;
  };

  const render = async (input: {
    entry: WorkflowEntry;
    route: GuideRoute;
    window: AbsoluteTimerange;
    widened: boolean;
    instance: GuideInstance | null;
    sampleMs: number;
  }): Promise<GuideState> => {
    const renderStart = performance.now();
    const result = await renderTestState({
      frameStore,
      dbEngine,
      registries,
      routeId: input.route.routeId,
      params: input.route.params,
      page: guidePage(input.entry.ref, input.instance),
      window: input.window,
      timeoutMs: options.timeoutMs,
      roundTimerange: options.roundTimerange,
      triggers: options.triggers,
      attributeEscapes: concurrency === 1,
    });
    return {
      rendered: {
        result,
        detail: {
          window: input.window,
          widened: input.widened,
          params: input.route.params,
          sampleMs: input.sampleMs,
          viewCheckMs: null,
          renderMs: performance.now() - renderStart,
          drawers: result.activations,
        },
      },
    };
  };

  const testGuide = async (entry: WorkflowEntry): Promise<FrameTestOutcome[]> => {
    const route = workflowRoute(frameStore, entry);
    if ('skipped' in route) {
      return Promise.all(
        [GUIDE_WORKFLOW_LABEL, GUIDE_INSTANCE_LABEL].map((label) =>
          runState(entry, label, async () => route),
        ),
      );
    }

    const workflowOutcome = await runState(entry, GUIDE_WORKFLOW_LABEL, async () => {
      const [window] = await routeWindows(route);
      return render({ entry, route, window, widened: false, instance: null, sampleMs: 0 });
    });
    const instanceOutcome = await runState(entry, GUIDE_INSTANCE_LABEL, async () => {
      const sampleStart = performance.now();
      const observed = observedRouteOf(frameStore, entry);
      const instanceRouteId = `${route.routeId}/${INSTANCE_ROUTE_SUFFIX}`;
      // The node host of the lookup instance, which the render below does not read.
      using host = new ViewLookupHost(frameStore);
      const [windows, lookups] = await Promise.all([
        // The instance key is unknown until the lookup, so its segment stays a placeholder.
        routeWindows({ routeId: instanceRouteId, params: route.params }),
        lookupInstance(frameStore, dbEngine, host, route, entry),
      ]);
      for (const [index, window] of windows.entries()) {
        const instance = await latestInstance(dbEngine, lookups, window, signal);
        if (instance !== null) {
          // The instance page drops the subject of a record observed under another route.
          const stale =
            instance.observedRoute !== '' && instance.observedRoute !== (observed?.routeId ?? '');
          const subject = stale ? '' : instance.subject;
          return render({
            entry,
            route: {
              routeId: instanceRouteId,
              params: { ...route.params, InstanceKey: instance.instanceKey },
            },
            window,
            widened: index > 0,
            instance: { ...instance, subject, stale },
            sampleMs: performance.now() - sampleStart,
          });
        }
      }
      return {
        skipped: 'the workflow has no detection record in the window this route renders at',
      };
    });
    return [workflowOutcome, instanceOutcome];
  };

  const outcomes = (await mapConcurrent(selected, concurrency, testGuide)).flat();
  return outcomes;
}

/** The route pattern the detection describes, or `null` for a pipeline or a detection without a page. */
function observedRouteOf(frameStore: FrameStore, entry: WorkflowEntry): ObservedRoute | null {
  const { execute } = entry.resolved.source;
  const host = frameStore.getFileFrame(entry.path);
  if (!('detect' in execute) || host === null) {
    return null;
  }
  return resolveObservedRoute(resolvedDetectionBase(execute.detect), {
    routes: frameStore.descendantRoutesOf(host.frameDocumentId),
  });
}

/**
 * Returns the workflow page route for `entry`, with the host's decoded
 * parameters bound. Returns a skip reason when the file has no host or a host
 * parameter is unbound.
 */
function workflowRoute(
  frameStore: FrameStore,
  entry: WorkflowEntry,
): GuideRoute | { skipped: string } {
  const host = frameStore.getFileFrame(entry.path);
  if (host === null) {
    return { skipped: 'no frame hosts the workflow file, so it has no detection pages' };
  }
  const { bound, unbound } = splitBoundParams(host.params);
  if (unbound.length > 0) {
    return { skipped: `the host route ${host.matchedPath} has an unbound parameter` };
  }
  const prefix = host.matchedPath === '' ? '' : `${host.matchedPath}/`;
  return {
    routeId: `${prefix}+/detections/workflows/{WorkflowName}`,
    params: { ...bound, WorkflowName: entry.name },
  };
}

/**
 * Returns a page block that loads the guide template lazily. The route page
 * normally loads route templates itself.
 */
function guidePage(ref: string, instance: GuideInstance | null): Block {
  return {
    '@block/page': {
      '@block/use_lazy': {
        ref: GUIDE_VIEW_TEMPLATE,
        params: {
          workflow_ref: ref,
          // Cells that need the observed frame's view are skipped with the subject.
          instance_key: instance === null || instance.stale ? null : instance.instanceKey,
          subject: instance?.subject ?? '',
        },
      },
    },
  };
}

/**
 * The view instance of `route` for the instance lookups of `entry`, with
 * `workflow_ref` bound to the entry's ref and the resources of its tables
 * discovered. `host` owns the instance.
 */
async function lookupInstance(
  frameStore: FrameStore,
  dbEngine: DBEngine,
  host: ViewLookupHost,
  route: GuideRoute,
  entry: WorkflowEntry,
): Promise<ViewInstanceNode> {
  return host.discover(dbEngine, async () => {
    const invocation = await frameStore.getRouteInvocation(frameIdOf(route), route.params);
    const { parameterized: view } = invocation;
    return invocation.withParameterized(
      view.withBindings(
        new Map([...view.bindings, ['workflow_ref', { param: { value: entry.ref } }]]),
      ),
    );
  });
}

/** Returns the encoded frame id, leaving unbound `{Name}` segments literal. */
function frameIdOf(route: GuideRoute): string {
  return encodeFrameIdSegments(resolveFrameLinkTarget(route.routeId, route.params).segments);
}

/** The query of the latest detection record of the bound `workflow_ref`, shared by every guide item. */
const LATEST_INSTANCE_QUERY = structuredQueryToNode({
  select: [
    {
      as: {
        InstanceKey: 'InstanceKey',
        // The instance page treats a record that describes its workflow's frame as having no subject.
        Subject: "if(SubjectFrameId = WorkflowFrameId, '', SubjectFrameId)",
        Route: 'Route',
      },
    },
  ],
  from: 'detections',
  where: 'WorkflowRef = {workflow_ref:String}',
  order_by: { by: { Timestamp: 'desc' } },
  limit: 1,
});

/**
 * Returns the latest matching detection record's instance key, described
 * frame, and route in `window`, or `null` when the route's `detections` table has no row.
 */
async function latestInstance(
  dbEngine: DBEngine,
  view: ViewInstanceNode,
  window: AbsoluteTimerange,
  signal: AbortSignal,
): Promise<GuideInstance | null> {
  const table = await firstValueWithAbort(
    dbEngine.execute(
      dbEngine.plan(dbEngine.compileStatement(view, LATEST_INSTANCE_QUERY, { timerange: window }), {
        closed: true,
      }),
      { kind: 'panel' },
    ),
    signal,
  );
  const [row] = table.toRecords();
  if (row === undefined) {
    return null;
  }
  return {
    instanceKey: String(row.InstanceKey),
    subject: String(row.Subject),
    observedRoute: String(row.Route ?? ''),
    stale: false,
  };
}

/** Empty timing and route details for a skipped or failed state. */
const EMPTY_DETAIL: FrameStateDetail = {
  window: null,
  widened: false,
  params: {},
  sampleMs: 0,
  viewCheckMs: null,
  renderMs: null,
  drawers: null,
};
