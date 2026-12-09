import type {
  WorkflowDefinition,
  WorkflowStepsInput,
} from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { Table } from '@noemata/table/table.ts';
import { decodeStepValue, type EncodedStepValue } from '../runtime/step_value_codec.ts';
import { SET_STEP_STATE_TYPE } from '../runtime/set_step_state_compiler.ts';
import { alertOutputStaging } from './alert_compiler.ts';
import type { AlertRetireReason } from './alert_config.ts';
import { ALERT_RETIREMENT_CONTEXT_VERSION, type AlertRetirementContext } from './alert_compiler.ts';
import {
  ALERT_RETIREMENT_CONTEXT_KEY,
  ALERT_RETIREMENT_EVALUATION_KEY,
  ALERT_STATE_COLUMNS,
  ALERT_STATE_KEY,
  ALERT_STATE_KEYS,
} from './alert_state.ts';

/**
 * Internal node used by {@link alertRetirementDefinition} to plan retirement stages.
 */
const ALERT_RETIREMENT_TYPE = '@expr/alert_retirement';

export interface AlertRetirementNodeProps {
  context: AlertRetirementContext;
  reason: AlertRetireReason;
}

/**
 * Describes whether carried alert state can be retired:
 *
 * - `none`: no alert state, or no instance in it is firing;
 * - `unsupported`: firing instances without a stored context of the current version;
 * - `ready`: firing instances and the context to retire them.
 */
export type AlertRetirementState =
  | { none: {} }
  | { unsupported: { firing: number } }
  | { ready: { firing: number; context: AlertRetirementContext } };

/** Reads the alert state and retirement context from a workflow's carried state entries. */
export function readAlertRetirement(
  entries: Readonly<Record<string, EncodedStepValue>>,
): AlertRetirementState {
  const encoded = entries[ALERT_STATE_KEY];
  if (encoded === undefined) {
    return { none: {} };
  }
  const state = decodeStepValue(encoded);
  if (!(state instanceof Table) || !state.hasColumn(ALERT_STATE_COLUMNS.level)) {
    return { none: {} };
  }
  let firing = 0;
  for (const level of state.getChild(ALERT_STATE_COLUMNS.level).toArray()) {
    if (level !== null) {
      firing += 1;
    }
  }
  if (firing === 0) {
    return { none: {} };
  }
  const encodedContext = entries[ALERT_RETIREMENT_CONTEXT_KEY];
  if (encodedContext === undefined || entries[ALERT_RETIREMENT_EVALUATION_KEY] === undefined) {
    return { unsupported: { firing } };
  }
  // Contexts from other versions may store a detection that this build plans differently.
  const context = decodeStepValue(encodedContext) as { version?: unknown };
  if (context.version !== ALERT_RETIREMENT_CONTEXT_VERSION) {
    return { unsupported: { firing } };
  }
  return { ready: { firing, context: context as AlertRetirementContext } };
}

/** Returns the state without the alert state and retirement context, or `null` when nothing else remains. */
export function withoutAlertState(state: {
  entries: Readonly<Record<string, EncodedStepValue>>;
}): { entries: Record<string, EncodedStepValue> } | null {
  const entries = Object.fromEntries(
    Object.entries(state.entries).filter(([key]) => !ALERT_STATE_KEYS.includes(key)),
  );
  return Object.keys(entries).length === 0 ? null : { entries };
}

/**
 * Builds a one-step workflow that closes firing instances in the carried alert
 * state. It evaluates the stored empty schema, plans the stored detection's
 * alert stages, emits retirement records and alert metrics, and skips `then`
 * branches. The output has one row per retired instance. Pass the workflow's
 * carried state.
 */
export function alertRetirementDefinition(options: {
  context: AlertRetirementContext;
  reason: AlertRetireReason;
  title: string;
}): WorkflowDefinition {
  const steps = [
    {
      '@expr/pipeline': [
        { '@expr/workflow_state': ALERT_RETIREMENT_EVALUATION_KEY },
        {
          [ALERT_RETIREMENT_TYPE]: {
            context: options.context,
            reason: options.reason,
          } satisfies AlertRetirementNodeProps,
        },
        { [SET_STEP_STATE_TYPE]: alertOutputStaging() },
      ],
    },
  ];
  return {
    enabled: true,
    title: options.title,
    schedule: false,
    // The pipeline holds internal nodes and staging callbacks that the authored schema does not admit.
    execute: { steps: steps as unknown as WorkflowStepsInput },
  };
}
