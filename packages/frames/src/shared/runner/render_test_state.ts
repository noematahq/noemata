import { describeError } from '@noemata/std/error.ts';
import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { RuntimeError } from '../blocks/runtime/engine_errors.ts';
import type { ExpressionInstanceClass } from '../blocks/runtime/expressions/expression_instance.ts';
import type { Reducer } from '../blocks/runtime/reducer.ts';
import type { Registry } from '../blocks/runtime/registry.ts';
import type { DBEngine } from '../db/db_engine.ts';
import type { FrameRouteParams } from '../db/frame_route_params.ts';
import type { FrameStore } from '../store/frame_store.ts';
import { buildRenderState } from './build_render_state.ts';
import { isCommandSkipped } from './is_command_skipped.ts';
import { runFrame } from './run_frame.ts';

/** A runtime error with its source location in the rendered document, when available. */
export interface RenderTestError {
  message: string;
  pointer?: string;
  /** Authored file position when the runtime can resolve the error's source. */
  source?: RuntimeError['source'];
  /** Readable node id, including its declared-id alias and positional path. */
  readablePath?: string;
  /**
   * The trigger whose opened surface reported the error: its JSON pointer in
   * the source document, or its readable node id when no pointer resolves.
   * Absent for an error of the page as loaded.
   */
  activator?: string;
}

/** The result of one test render. */
export interface RenderTestResult {
  settled: boolean;
  /** The page's errors, then those of each opened trigger surface. */
  errors: RenderTestError[];
  /** Nodes still suspended when the render did not settle. */
  pendingNodes: string[];
  /** How many trigger surfaces the render opened. */
  activations: number;
}

export interface RenderTestStateOptions {
  frameStore: FrameStore;
  dbEngine: DBEngine;
  registries: { reducer: Registry<Reducer>; compiler: Registry<ExpressionInstanceClass> };
  /** Route, with `{Name}` segments bound by {@link params}. */
  routeId: string;
  params: FrameRouteParams;
  /** See `RunFrameOptions.page`. */
  page?: Block;
  /** URL state; {@link window} overrides its `from` and `to` values. */
  url?: Record<string, string>;
  localStorage?: Record<string, unknown>;
  window: AbsoluteTimerange;
  timeoutMs?: number;
  roundTimerange: boolean;
  /** See `RunFrameOptions.triggers`. */
  triggers: boolean;
  /**
   * Whether escaped errors can be attributed to this render. Enable only when
   * renders run sequentially because `runFrame` uses process-global handlers.
   */
  attributeEscapes: boolean;
}

/** Renders one route state and returns its errors and pending nodes. */
export async function renderTestState(options: RenderTestStateOptions): Promise<RenderTestResult> {
  const { window } = options;
  // Override the state's URL range so case values are capped by the test window.
  const stateEnvironment = buildRenderState({
    url: {
      ...options.url,
      from: new Date(window.start).toISOString(),
      to: new Date(window.end).toISOString(),
    },
    localStorage: options.localStorage,
  });

  try {
    const result = await runFrame({
      frameStore: options.frameStore,
      dbEngine: options.dbEngine,
      routeId: options.routeId,
      params: options.params,
      page: options.page,
      stateEnvironment,
      registries: options.registries,
      timeoutMs: options.timeoutMs,
      roundTimerange: options.roundTimerange,
      triggers: options.triggers,
      // Test renders check the page without running commands, so the errors
      // of the commands a page evaluates while loading are not page failures.
      commands: null,
    });
    const engineErrors = result.errors.filter(isReported).map((error) => ({
      message: error.message,
      source: error.source,
      pointer: error.pointer ?? undefined,
      readablePath: error.readablePath,
    }));
    const activationErrors = result.activations.flatMap((activation) => [
      ...activation.errors.filter(isReported).map((error) => ({
        message: error.message,
        source: error.source,
        pointer: error.pointer ?? undefined,
        readablePath: error.readablePath,
        activator: activation.pointer ?? activation.activator,
      })),
      ...(activation.settled
        ? []
        : [
            {
              message: `did not settle after opening the trigger's surface${
                activation.pendingNodes.length > 0 ? `: ${activation.pendingNodes.join(', ')}` : ''
              }`,
              pointer: activation.pointer ?? undefined,
              activator: activation.pointer ?? activation.activator,
            },
          ]),
    ]);
    // The multicast query pipeline can report one error through both paths.
    // Use escaped errors only when the engine recorded no error.
    const escapedErrors =
      options.attributeEscapes && engineErrors.length === 0
        ? result.unhandledErrors
            .filter(isReported)
            .map((error) => ({ message: describeError(error) }))
        : [];
    return {
      settled: result.settled,
      errors: [...engineErrors, ...escapedErrors, ...activationErrors],
      pendingNodes: result.pendingNodes,
      activations: result.activations.length,
    };
  } catch (error) {
    // Include failures that occur before rendering, such as route resolution.
    return {
      settled: false,
      errors: [{ message: describeError(error) }],
      pendingNodes: [],
      activations: 0,
    };
  }
}

function isReported(error: unknown): boolean {
  return !isCommandSkipped(error);
}
