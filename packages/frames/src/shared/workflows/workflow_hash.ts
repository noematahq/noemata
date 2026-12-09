import { sha256 } from '@noble/hashes/sha2.js';
import { stringify } from '@noemata/std/stringify.ts';
import type { NormalizedWorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { ResolvedWorkflowSchedule } from '@noemata/frames-schema/workflows/workflow_schedule.ts';
import {
  DEFAULT_WORKFLOW_TIMEZONE,
  isCalendarSchedule,
} from '@noemata/frames-schema/workflows/workflow_schedule.ts';
import type { PinnedConnector } from '@noemata/frames-schema/connectors/pinned_connector.ts';
import { withoutWorkflowBranches } from './workflow_branches.ts';
import type { WorkflowTemplateDependencies } from './workflow_template_dependencies.ts';

const encoder = new TextEncoder();

/** The two hex digits of each byte value. */
const HEX_DIGITS: readonly string[] = Array.from({ length: 256 }, (_, byte) =>
  byte.toString(16).padStart(2, '0'),
);

/**
 * `bytes` as lowercase hex in one flat string. A string built by repeated
 * concatenation stays a rope of one string per byte, which an instance
 * keeps for its lifetime; `join` writes one sequential string.
 */
function flatHex(bytes: Uint8Array): string {
  const digits = new Array<string>(bytes.length);
  for (let index = 0; index < bytes.length; index++) {
    digits[index] = HEX_DIGITS[bytes[index]!]!;
  }
  return digits.join('');
}

/**
 * The workflow identity carried on every record's instrumentation scope as
 * `noemata.workflow.hash`: SHA-256 hex over the stable JSON encoding of the
 * executable body, referenced helper definitions, connectors the body calls,
 * literal template inputs, and evaluation schedule. Follow-up branches, the workflow ref, and state version are excluded.
 * This uses `@noble/hashes` because
 * the detection schema shares this module's browser import graph.
 */
export function computeWorkflowHash(options: {
  execute: NormalizedWorkflowExecute;
  schedule: ResolvedWorkflowSchedule | false;
  /** Resolved template inputs; absent for inline execution. */
  params?: Readonly<Record<string, unknown>>;
  /** Reachable block/expression helpers; absent when the execution uses none. */
  templates?: WorkflowTemplateDependencies;
  /** Connectors the execution calls, by ref; absent when it calls none. Branch connectors are excluded. */
  connectors?: Readonly<Record<string, PinnedConnector>>;
}): string {
  const grid =
    options.schedule === false
      ? null
      : {
          every: options.schedule.every,
          delay: options.schedule.delay ?? null,
          window: options.schedule.window ?? null,
          timezone: calendarTimezoneInput(options.schedule),
        };
  const inputs: unknown[] = [withoutWorkflowBranches(options.execute), grid, options.params ?? {}];
  if (options.templates !== undefined && Object.keys(options.templates).length > 0) {
    inputs.push(options.templates);
  }
  if (options.connectors !== undefined && Object.keys(options.connectors).length > 0) {
    inputs.push(options.connectors);
  }
  return flatHex(sha256(encoder.encode(stringify(inputs))));
}

/**
 * The calendar timezone's hash input: `null` for interval cadences and for
 * {@link DEFAULT_WORKFLOW_TIMEZONE}, which keeps the hash of definitions that
 * omit the timezone.
 */
function calendarTimezoneInput(schedule: ResolvedWorkflowSchedule): string | null {
  if (!isCalendarSchedule(schedule) || schedule.timezone === DEFAULT_WORKFLOW_TIMEZONE) {
    return null;
  }
  return schedule.timezone;
}
