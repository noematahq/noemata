import { describeError } from '@noemata/std/error.ts';
import { mapConcurrent } from '@noemata/std/map_concurrent.ts';
import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
import type { ExprTimerangeInput } from '@noemata/frames-schema/blocks/nodes/expressions/timerange/timerange_schema.ts';
import type { PageRoutes } from '@noemata/frames-schema/document/page_definition.ts';
import {
  FRAME_EXTENSION,
  PAGE_EXTENSION,
  pathToFrameDocumentId,
  pathToPageId,
} from '@noemata/frames-store/get_frame_paths.ts';
import { createBlockRegistry } from '../blocks/registry/create_block_registry.ts';
import { createExpressionRegistry } from '../blocks/registry/create_expression_registry.ts';
import type { ExpressionInstanceClass } from '../blocks/runtime/expressions/expression_instance.ts';
import type { Reducer } from '../blocks/runtime/reducer.ts';
import type { Registry } from '../blocks/runtime/registry.ts';
import type { DBEngine } from '../db/db_engine.ts';
import type { FrameRouteParams } from '../db/frame_route_params.ts';
import type { FrameStore } from '../store/frame_store.ts';
import type { ViewChecks } from '../db/db_view_metadata.ts';
import { checkViewTables, type ViewTableIssue } from './check_view_tables.ts';
import { resolveFrameSelection } from './frame_selection.ts';
import { resolveRenderWindow } from './render_window.ts';
import { resolveRouteParams, type HostSamples } from './resolve_route_params.ts';
import { renderTestState, type RenderTestError } from './render_test_state.ts';
import { testWindows } from './test_window.ts';
import { collectFrameTestReport } from './collect_frame_test_report.ts';

/** An explicit state combination to validate a single frame against. */
export interface FrameTestCase {
  /** Route this case applies to, `{Name}` segments included. */
  route: string;
  /** Route params (column → value). Required params absent here are sampled. */
  params?: FrameRouteParams;
  /** Raw URL query params (merged over the default window). */
  url?: Record<string, string>;
  /** Stored localStorage entries, keyed by full (frame-scoped) key. */
  localStorage?: Record<string, unknown>;
}

/** The result of validating one frame under one state combination. */
export interface FrameTestOutcome {
  /** Route of the tested frame, or the workflow ref of a tested guide. */
  target: string;
  /** `default` or `case N`. */
  label: string;
  settled: boolean;
  /** Set when the frame couldn't be validated (e.g. a required param with no sampleable value). */
  skipped?: string;
  /** The page's errors, then those of each opened trigger surface (see `RenderTestError.activator`). */
  errors: RenderTestError[];
  /** How many trigger surfaces the render opened. Absent when nothing rendered. */
  activations?: number;
  /** Still-suspended nodes when the frame did not settle. */
  pendingNodes: string[];
  /**
   * View tables whose columns the backend could not resolve, checked once per
   * frame (so it rides on the `default` outcome, not on every case).
   *
   * Separate from {@link errors} because it is a different claim: an error is
   * something a render hit, this is something a render would never have to hit
   * — the view is broken whether or not a query happens to touch the broken
   * part. Both fail the run.
   */
  viewIssues?: ViewTableIssue[];
}

export interface FrameTestReport {
  /** True when every non-skipped outcome settled and no state or suite error occurred. */
  ok: boolean;
  outcomes: FrameTestOutcome[];
  /** Escaped errors captured during concurrent tests, without attribution to a frame. */
  unhandledErrors: string[];
}

/** Where a run has got to: one frame state out of the total it will render. */
interface FrameTestProgress {
  /** See {@link FrameTestOutcome.target}. */
  target: string;
  /** `default` or `case N`. */
  label: string;
  /** 1-based position of this state in the run. */
  index: number;
  /** Frame states this run will render in total. */
  total: number;
}

/** How one frame state ran, for progress reporting. */
export interface FrameStateDetail {
  /** The window the state rendered at; null when its params did not resolve and nothing rendered. */
  window: AbsoluteTimerange | null;
  /** True when no param value was found in the capped window, so the state used its declared window. */
  widened: boolean;
  /** The route params the state rendered under, supplied and sampled. */
  params: FrameRouteParams;
  /** Time spent resolving params, including live sampling. */
  sampleMs: number;
  /** Time spent checking the view's tables; null when this state did not check them. */
  viewCheckMs: number | null;
  /** Time spent rendering; null when nothing rendered. */
  renderMs: number | null;
  /** Trigger surfaces the render opened; null when nothing rendered. */
  drawers: number | null;
}

/**
 * Emitted as each frame state is rendered, so a caller can report progress on a
 * run that takes a live query per frame and is otherwise silent until the end.
 */
export type FrameTestEvent =
  | { started: FrameTestProgress }
  | {
      finished: FrameTestProgress & {
        outcome: FrameTestOutcome;
        detail: FrameStateDetail;
      };
    };

/** One state the run will render: a route, the case it renders under, and its window. */
interface PlanStep {
  routeId: string;
  label: string;
  testCase: FrameTestCase;
  /** Whether this step also probes the route's view tables. */
  checkView: boolean;
  /** The route's chain-inherited `settings.default_timerange`, for param sampling. */
  defaultTimerange: ExprTimerangeInput | undefined;
}

export interface TestFramesOptions {
  frameStore: FrameStore;
  dbEngine: DBEngine;
  /**
   * Explicit per-frame state combinations to validate. A frame named here is
   * also **selected**: see {@link routes}. A frame selected only by a case
   * renders its cases and not its default — the case states the state to render
   * under, so the sampled default would be a second, unasked-for render.
   */
  cases?: FrameTestCase[];
  /**
   * Routes to render, each under its default state. Selects, the way
   * {@link cases} does, so naming either restricts the run to the union of the
   * two; naming neither renders every routable target.
   *
   * An id here that matches no routable target is an error rather than an empty
   * run — a mistyped id must not read as a clean pass. Ids are routes,
   * `{Param}` segments included
   * (`@claude_code/sessions/{SessionId}/timeline`).
   */
  routes?: readonly string[];
  /**
   * The widest window a state renders at. Each state resolves its own window
   * (a case's `from`/`to`, else the route's chain-inherited
   * `settings.default_timerange`, else the built-in default) and keeps only its
   * last `maxWindowMs`. When a required param has no sampleable value in that
   * capped window, the state samples and renders at its full window instead.
   */
  maxWindowMs: number;
  /** Per-render settle budget. */
  timeoutMs?: number;
  /** See `RunFrameOptions.roundTimerange`. */
  roundTimerange: boolean;
  /** See `RunFrameOptions.triggers`. */
  triggers: boolean;
  /**
   * How many frame states to render in parallel. Defaults to 1. Sequential
   * renders attribute escaped errors to the active frame; concurrent renders
   * report them in `FrameTestReport.unhandledErrors` and fail the suite.
   */
  concurrency?: number;
  /**
   * An explicit set of workspace file paths to render. Used by the changed-files
   * flow, whose affected targets are exact paths resolved from the dependency
   * graph — passed as a set rather than reconstructed as globs. Non-routable
   * paths (e.g. `.templates.json`) match no target. Absent, every routable
   * target is rendered.
   */
  only?: ReadonlySet<string>;
  /**
   * Aborts the live param sampling each frame may need before it renders. The
   * renders themselves are bounded by {@link timeoutMs}.
   */
  signal: AbortSignal;
  /**
   * Progress reporter, called as each frame state starts and finishes. Optional
   * because it is pure reporting: a caller that only wants the report (the
   * per-edit hook, tests) passes nothing.
   */
  onEvent?: (event: FrameTestEvent) => void;
}

/**
 * The routes one candidate id renders under: one per section its page declares,
 * plus the id itself when no section covers its own URL.
 *
 * A page's own URL renders whichever section `routes.default` names, so a
 * default that names a declared section makes the two ids one screen and only
 * the section ids are rendered. With no default — or one naming a key the page
 * does not declare — the page's own URL renders an empty outlet, a tree no
 * section id covers, so it is rendered too.
 */
function renderedRouteIds(id: string, routes: PageRoutes | undefined): string[] {
  const keys = Object.keys(routes?.children ?? {});
  if (keys.length === 0) {
    return [id];
  }
  const sections = keys.map((key) => `${id}/${key}`);
  const defaultKey = routes?.default;
  return defaultKey !== undefined && keys.includes(defaultKey) ? sections : [id, ...sections];
}

/**
 * Render every frame in the store against a live backend and collect the
 * runtime errors static validation can't see (SQL execution, expression /
 * reducer failures, never-settles). Each frame is validated under its default
 * state (its window capped by {@link TestFramesOptions.maxWindowMs} and,
 * for required params, a sampled value) plus any explicit
 * {@link FrameTestCase}s. Backend-agnostic:
 * the caller supplies the {@link DBEngine}.
 */
export async function testFrames(options: TestFramesOptions): Promise<FrameTestReport> {
  return collectFrameTestReport(options.concurrency ?? 1, () => renderFrameStates(options));
}

/** Resolves and renders the selected frame states. */
async function renderFrameStates(options: TestFramesOptions): Promise<FrameTestOutcome[]> {
  const {
    frameStore,
    dbEngine,
    cases = [],
    maxWindowMs,
    timeoutMs,
    roundTimerange,
    triggers,
    only,
    signal,
    onEvent,
    concurrency = 1,
  } = options;

  // Shared across every render so lazy module loading is paid once.
  const registries: { reducer: Registry<Reducer>; compiler: Registry<ExpressionInstanceClass> } = {
    reducer: createBlockRegistry(),
    compiler: createExpressionRegistry(),
  };
  // Shared across every route of the run: the packs' views repeat per frame.
  const checked: ViewChecks = new Map();

  // Every routable target: frames and standalone pages. A page renders through
  // the same `@block/frame` root as a frame (its route resolves to the page's
  // page over the borrowed view), so the only difference here is enumeration.
  const tree = frameStore.getFrameTree();
  const paths = [...tree.entries.keys()].filter((path) => !only || only.has(path));
  const candidates = [
    ...new Set([
      ...paths.filter((path) => path.endsWith(`.${FRAME_EXTENSION}`)).map(pathToFrameDocumentId),
      ...paths.filter((path) => path.endsWith(`.${PAGE_EXTENSION}`)).map(pathToPageId),
    ]),
  ].sort();

  // A page's sections are routes of their own, and its document is the only
  // place they are declared — so the enumeration reads it. Only for a candidate
  // a `*.page.json` sits at: `tryGetPageDocument` on an id with no page reloads
  // the frame tree looking for one, which drops every cache derived from it.
  const pageIds = new Set(
    [...tree.entries.keys()]
      .filter((path) => path.endsWith(`.${PAGE_EXTENSION}`))
      .map(pathToPageId),
  );
  const pageRoutes = new Map(
    await Promise.all(
      candidates
        .filter((id) => pageIds.has(id))
        .map(
          async (id) => [id, (await frameStore.tryGetPageDocument(id))?.definition.routes] as const,
        ),
    ),
  );
  // Expand each inherited file to the host routes required by its scope.
  const hostRoutes = await Promise.all(candidates.map((id) => frameStore.inheritedTestRoutes(id)));
  const routeIds = candidates.flatMap((id, index) =>
    hostRoutes[index]!.flatMap((route) => renderedRouteIds(route, pageRoutes.get(id))),
  );

  const casesByRoute = new Map<string, FrameTestCase[]>();
  for (const testCase of cases) {
    const list = casesByRoute.get(testCase.route) ?? [];
    list.push(testCase);
    casesByRoute.set(testCase.route, list);
  }

  // One instant for the whole run, so two routes sharing a window compile the
  // same sampling SQL and the engine's result cache collapses them — a fresh
  // `Date.now()` per call puts a different literal in every statement and makes
  // each one a miss. It also means every route is validated against the same
  // window rather than one that drifts as the sweep runs.
  const now = Date.now();
  // Reuse one host-param sample for inherited routes in the same run.
  const hostSamples: HostSamples = new Map();

  // Applied before the route chains are read below, so an unselected route
  // costs no `resolveRoutePlan`.
  const selected = resolveFrameSelection({
    routeIds,
    routes: options.routes ?? [],
    caseRoutes: [...casesByRoute.keys()],
  });

  /**
   * The params a case renders under and the window it renders at, or the
   * outcome that stands in when no params resolve. Split out of the render so
   * the view check can run against the same params without sampling twice.
   *
   * Sampling tries the capped window first and the full window second, so a
   * sparse entity is still found; the render then reads the window the sample
   * came from.
   */
  const resolveCaseParams = async (
    routeId: string,
    label: string,
    testCase: FrameTestCase,
    defaultTimerange: ExprTimerangeInput | undefined,
  ): Promise<
    | { params: FrameRouteParams; window: AbsoluteTimerange; widened: boolean }
    | { outcome: FrameTestOutcome }
  > => {
    const declared = resolveRenderWindow({
      window: undefined,
      url: testCase.url,
      defaultTimerange,
      now,
    });
    const windows = testWindows(declared, maxWindowMs);
    try {
      for (const [index, candidate] of windows.entries()) {
        const params = await resolveRouteParams({
          frameStore,
          dbEngine,
          routeId,
          supplied: testCase.params,
          timerange: candidate,
          signal,
          hostSamples,
        });
        if (params !== null) {
          return { params, window: candidate, widened: index > 0 };
        }
      }
    } catch (error) {
      return {
        outcome: {
          target: routeId,
          label,
          settled: false,
          errors: [{ message: describeError(error) }],
          pendingNodes: [],
        },
      };
    }
    return {
      outcome: {
        target: routeId,
        label,
        settled: false,
        skipped:
          'required param has no value in the window this route renders at (supply one with --case)',
        errors: [],
        pendingNodes: [],
      },
    };
  };

  const renderCase = async (
    routeId: string,
    label: string,
    testCase: FrameTestCase,
    params: FrameRouteParams,
    window: AbsoluteTimerange,
  ): Promise<FrameTestOutcome> => {
    const result = await renderTestState({
      frameStore,
      dbEngine,
      registries,
      routeId,
      params,
      url: testCase.url,
      localStorage: testCase.localStorage,
      window,
      timeoutMs,
      roundTimerange,
      triggers,
      // Concurrent escaped errors belong to the suite because their source is unknown.
      attributeEscapes: concurrency === 1,
    });
    return { target: routeId, label, ...result };
  };

  /**
   * One planned step: resolve its params, check the frame's view when this is
   * the step that owns that, then render.
   *
   * The view check runs **before** the render rather than after, so a broken
   * view is reported even when the render then fails for a downstream reason —
   * and it runs at all because a render only exercises what its queries happen
   * to touch. A table nothing queries, or a scalar only a filter affordance
   * reads, is invisible to the render and named here.
   */
  const runStep = async (
    step: PlanStep,
  ): Promise<{ outcome: FrameTestOutcome; detail: FrameStateDetail }> => {
    const sampleStart = performance.now();
    const resolved = await resolveCaseParams(
      step.routeId,
      step.label,
      step.testCase,
      step.defaultTimerange,
    );
    const sampleMs = performance.now() - sampleStart;
    if ('outcome' in resolved) {
      return {
        outcome: resolved.outcome,
        detail: {
          window: null,
          widened: false,
          params: step.testCase.params ?? {},
          sampleMs,
          viewCheckMs: null,
          renderMs: null,
          drawers: null,
        },
      };
    }
    const viewCheckStart = performance.now();
    const viewIssues = step.checkView
      ? await checkViewTables({
          frameStore,
          dbEngine,
          routeId: step.routeId,
          params: resolved.params,
          signal,
          checked,
        })
      : [];
    const viewCheckMs = step.checkView ? performance.now() - viewCheckStart : null;
    const renderStart = performance.now();
    const outcome = await renderCase(
      step.routeId,
      step.label,
      step.testCase,
      resolved.params,
      resolved.window,
    );
    return {
      outcome: {
        ...outcome,
        ...(viewIssues.length > 0 ? { viewIssues } : {}),
      },
      detail: {
        window: resolved.window,
        widened: resolved.widened,
        params: resolved.params,
        sampleMs,
        viewCheckMs,
        renderMs: performance.now() - renderStart,
        drawers: outcome.activations ?? null,
      },
    };
  };

  // TODO(view-check): the view check below covers a frame's own tables. Still
  // render-dependent: `@block/frame` embed references (a dangling embed id is
  // invisible until something renders it, and a broken *embedded* frame surfaces
  // only intermittently), and an unsampleable param column, which is still
  // swallowed into `skipped` rather than reported.

  // Every state this run will render, resolved up front so progress can be
  // reported against a known total.
  //
  // `checkView` marks the one entry per **view source** that also probes the
  // view's tables. Not per route: a case doesn't vary the view, and neither
  // does a nested route — every child of one host borrows that host's view, so
  // checking per route would fire the same probes once per section and, on a
  // pack whose view carries dozens of inherited tables, turn one check into
  // dozens of identical ones.
  const checkedViewSources = new Set<string>();
  const plan: PlanStep[] = [];
  // Resolved together: each route's plan is an independent read of its chain,
  // and the `checkedViewSources` bookkeeping below needs them all anyway. It
  // also carries the window each route declares, so the sampling below needs no
  // second walk. A route whose plan doesn't resolve is checked anyway, so the
  // failure is reported against it rather than swallowed here.
  const routePlans = await Promise.all(
    selected.map(({ routeId }) =>
      frameStore
        .resolveRoutePlan(routeId)
        .then((routePlan) => ({
          viewSourceId: routePlan.viewSourceId as string | null,
          defaultTimerange: routePlan.settings.default_timerange,
        }))
        .catch(() => ({ viewSourceId: null, defaultTimerange: undefined })),
    ),
  );
  for (const [index, { routeId, rendersDefault }] of selected.entries()) {
    const { viewSourceId, defaultTimerange } = routePlans[index]!;
    const firstStep = plan.length;
    if (rendersDefault) {
      plan.push({
        routeId,
        label: 'default',
        testCase: { route: routeId },
        checkView: false,
        defaultTimerange,
      });
    }
    for (const [caseIndex, testCase] of (casesByRoute.get(routeId) ?? []).entries()) {
      plan.push({
        routeId,
        label: `case ${caseIndex + 1}`,
        testCase,
        checkView: false,
        defaultTimerange,
      });
    }
    // The check rides whichever step this route pushed first — a route selected
    // only by cases has no default step to carry it. Every selected route
    // pushes at least one, so the stamp always lands.
    if (viewSourceId === null || !checkedViewSources.has(viewSourceId)) {
      plan[firstStep]!.checkView = true;
    }
    if (viewSourceId !== null) {
      checkedViewSources.add(viewSourceId);
    }
  }

  const outcomes = await mapConcurrent(plan, concurrency, async (step, position) => {
    const progress: FrameTestProgress = {
      target: step.routeId,
      label: step.label,
      index: position + 1,
      total: plan.length,
    };
    onEvent?.({ started: progress });
    const { outcome, detail } = await runStep(step);
    onEvent?.({ finished: { ...progress, outcome, detail } });
    return outcome;
  });
  return outcomes;
}
