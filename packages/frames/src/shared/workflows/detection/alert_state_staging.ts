import type { SetStepStateProps } from '../runtime/set_step_state_compiler.ts';
import type { StagedStateWrite } from '../runtime/step_staging_context.ts';
import {
  ALERT_RETIREMENT_CONTEXT_VERSION,
  expectAlertResult,
  type AlertRetirementContext,
  type RetainedAlertDetection,
  type StatefulAlertDetection,
} from './alert_compiler.ts';
import {
  ALERT_RETIREMENT_CONTEXT_KEY,
  ALERT_RETIREMENT_EVALUATION_KEY,
  ALERT_STATE_KEY,
  ALERT_STATE_KEYS,
} from './alert_state.ts';
import type { ObservedRoute } from './observed_route.ts';

/**
 * Stages alert state, the retirement context, and the empty evaluation table.
 * Removes all three stored values when the alert state has no instances. A
 * run that stages state builds the retirement context.
 */
export class AlertStateStaging implements SetStepStateProps {
  readonly #detection: StatefulAlertDetection;
  readonly #observedRoute: ObservedRoute | null;
  /** Names of aggregate scalars on the detection's `from` view table, shared with the view relation. */
  readonly #aggregateScalars: readonly string[];

  constructor(
    detection: StatefulAlertDetection,
    observedRoute: ObservedRoute | null,
    aggregateScalars: readonly string[],
  ) {
    this.#detection = detection;
    this.#observedRoute = observedRoute;
    this.#aggregateScalars = aggregateScalars;
  }

  state(value: unknown): Record<string, StagedStateWrite> {
    const { state, retirement } = expectAlertResult(value);
    if (state === null) {
      throw new TypeError('A persistent alert requires a state projection.');
    }
    if (state.numRows === 0) {
      return Object.fromEntries(ALERT_STATE_KEYS.map((key) => [key, { remove: {} }]));
    }
    const context: AlertRetirementContext = {
      version: ALERT_RETIREMENT_CONTEXT_VERSION,
      detection: retainedDetection(this.#detection),
      observedRoute: this.#observedRoute,
      aggregateScalars: this.#aggregateScalars,
      workflowFrame: retirement.workflowFrame,
    };
    return {
      [ALERT_STATE_KEY]: { set: state.withSource(undefined) },
      [ALERT_RETIREMENT_CONTEXT_KEY]: { set: context },
      [ALERT_RETIREMENT_EVALUATION_KEY]: { set: retirement.evaluation.withSource(undefined) },
    };
  }

  output(value: unknown): unknown {
    return expectAlertResult(value).output;
  }
}

/** `detection` without its `then` branches. */
function retainedDetection(detection: StatefulAlertDetection): RetainedAlertDetection {
  return Object.fromEntries(
    Object.entries(detection).map(([kind, { then: _then, ...definition }]) => [kind, definition]),
  ) as RetainedAlertDetection;
}
