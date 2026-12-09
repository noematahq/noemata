import type { DBWork } from '@noemata/std/db_work.ts';
import { getResourceIdentity } from '../config/resource_identity.ts';
import { activeComponent, activeWorkflowRef } from './component_context.ts';
import { activeNodeTelemetryContext, queryWindowSeconds } from './node_context.ts';
import {
  identityLogEntries,
  STATEMENT_IDENTITY_FIELDS,
  type StatementIdentityLogKey,
} from './statement_identity.ts';

/** The `app` field every Noemata `log_comment` carries, so `system.query_log` can be filtered to Noemata's own statements. */
const DB_LOG_COMMENT_APP = 'noemata';

/**
 * Attribution fields for a statement's plan, identity, engine node, query
 * context, and workflow. Fields are omitted when their values or contexts are
 * absent.
 */
export interface DBStatementAttribution extends Partial<Record<StatementIdentityLogKey, string>> {
  /** `QueryPlan.id`: the digest of the planned statement, shared by its executions. */
  plan?: string;
  /** The readable path of the engine node that ran the statement. */
  node?: string;
  /** The ref of the workflow the statement ran for. */
  workflow?: string;
  /** The bucket interval of the statement's query context in whole seconds. */
  bucket_seconds?: number;
  /** The length of the time range of the statement's query context in whole seconds. */
  window_seconds?: number;
}

const ATTRIBUTION_FIELDS = [
  'plan',
  ...STATEMENT_IDENTITY_FIELDS.map(({ logKey }) => logKey),
  'node',
  'workflow',
] as const;

const NUMERIC_ATTRIBUTION_FIELDS = ['bucket_seconds', 'window_seconds'] as const;

/** Maximum length of a relayed attribution value; longer values are dropped. */
const MAX_ATTRIBUTION_LENGTH = 512;

/** Whether `value` is a string an attribution field accepts. */
function isAttributionValue(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ATTRIBUTION_LENGTH;
}

/** Returns whether a numeric attribution value is a non-negative safe integer. */
function isNumericAttributionValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Returns attribution from the active node and workflow contexts. */
function activeAttribution(): DBStatementAttribution {
  const node = activeNodeTelemetryContext();
  const workflow = activeWorkflowRef();
  const query = node?.dbContext;
  const windowSeconds = query === undefined ? undefined : queryWindowSeconds(query);
  return {
    ...(node?.planId !== undefined ? { plan: node.planId } : {}),
    ...(node?.identity !== undefined ? identityLogEntries(node.identity) : {}),
    ...(node !== undefined ? { node: node.nodePath() } : {}),
    ...(workflow !== undefined ? { workflow } : {}),
    ...(query?.bucketSeconds !== undefined ? { bucket_seconds: query.bucketSeconds } : {}),
    ...(windowSeconds !== undefined ? { window_seconds: windowSeconds } : {}),
  };
}

/**
 * Returns the ClickHouse `log_comment` for a statement as compact JSON. The
 * tag names the app, component, and query kind. It includes attribution from
 * the active node and workflow contexts, or from `relayed` for a browser
 * statement forwarded by the server. The attribution includes the bucket
 * interval and the time range length of the active node's query context in
 * whole seconds, as `bucket_seconds` and `window_seconds`. The tag includes
 * service, instance, environment, and deployment when the telemetry resource
 * defines them.
 */
export function dbLogComment(work: DBWork, relayed?: DBStatementAttribution): string {
  const identity = getResourceIdentity();
  const component = activeComponent();
  const { workflow, ...attribution } = relayed ?? activeAttribution();
  return JSON.stringify({
    app: DB_LOG_COMMENT_APP,
    ...(component !== undefined ? { component } : {}),
    ...(workflow !== undefined ? { workflow } : {}),
    kind: work.kind,
    ...attribution,
    ...(identity ? { service: identity.serviceName, instance: identity.instanceId } : {}),
    ...(identity?.environment != null ? { environment: identity.environment } : {}),
    ...(identity?.deployment != null ? { deployment: identity.deployment } : {}),
  });
}

/**
 * Reads attribution fields from a relayed statement's `log_comment` for the
 * server's tag. String values must be nonempty and no longer than
 * {@link MAX_ATTRIBUTION_LENGTH}. `bucket_seconds` and `window_seconds` must
 * be non-negative safe integers. Fields with other values are dropped, and
 * other tags yield an empty attribution.
 */
export function relayedAttribution(logComment: string | null | undefined): DBStatementAttribution {
  if (logComment === null || logComment === undefined) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(logComment);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  const tag = parsed as Record<string, unknown>;
  if (tag.app !== DB_LOG_COMMENT_APP) {
    return {};
  }
  const attribution: DBStatementAttribution = {};
  for (const field of ATTRIBUTION_FIELDS) {
    const value = tag[field];
    if (isAttributionValue(value)) {
      attribution[field] = value;
    }
  }
  for (const field of NUMERIC_ATTRIBUTION_FIELDS) {
    const value = tag[field];
    if (isNumericAttributionValue(value)) {
      attribution[field] = value;
    }
  }
  return attribution;
}
