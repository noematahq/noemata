import { q, type QueryExpressionNode, type QueryBuilder } from '@noemata/sql/query_node.ts';
import type { QueryFlatGroupByClause } from '@noemata/sql/structured_query.ts';
import type { WorkflowThen } from '@noemata/frames-schema/workflows/workflow_then.ts';
import type { ComposedEmitValue } from '@noemata/frames-schema/effects/composed_emit.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import {
  detectionGroupNames,
  type DetectionDefinition,
  type DetectionSource,
  type ResolvedDetectionDefinition,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { ATTR_NOEMATA_FRAME_ID, ATTR_NOEMATA_ROUTE } from '@noemata/telemetry/semconv';
import { identifyingValue } from '../records/identity_values.ts';
import type { DescendantFrameRoute } from '../../store/route_trie.ts';
import { parseDynamicSegment } from '../../store/route_segment.ts';

/** A literal route segment or a column placeholder in a route pattern. */
export type ObservedRouteSegment = { literal: string } | { column: string };

/** The route of the frame a detection describes, split into segments. */
export interface ObservedRoute {
  /** The route, with a `{Column}` segment for each placeholder. */
  routeId: string;
  segments: ObservedRouteSegment[];
}

/** Returns the fields shared by the detection variants, authored or resolved. */
export function resolvedDetectionBase(input: DetectionDefinition | ResolvedDetectionDefinition): {
  from: DetectionSource;
  observed_route?: string;
  then?: WorkflowThen;
  group_by?: QueryFlatGroupByClause;
} {
  if ('extract' in input) {
    return input.extract;
  }
  if ('threshold' in input) {
    return input.threshold;
  }
  if ('appears' in input) {
    return input.appears;
  }
  if ('disappears' in input) {
    return input.disappears;
  }
  if ('value_change' in input) {
    return input.value_change;
  }
  if ('changes' in input) {
    return input.changes;
  }
  return input.burn_rate;
}

/** Parses a route pattern into literal and column segments. */
export function parseObservedRoute(routeId: string): ObservedRoute {
  if (routeId === '') {
    throw new DetectionConfigError('observed_route must name a route.');
  }
  const segments = routeId.split('/').map((segment): ObservedRouteSegment => {
    const column = parseDynamicSegment(segment);
    return column === null ? { literal: segment } : { column };
  });
  return { routeId, segments };
}

/** Returns the output column names referenced by a route pattern. */
function observedRouteColumns(observed: ObservedRoute): string[] {
  return observed.segments.flatMap((segment) => ('column' in segment ? [segment.column] : []));
}

/**
 * Resolves `observed_route` or infers a descendant route whose params appear
 * in `group_by`. Inference selects the route with the most params and prefers
 * a parent over its tied subroutes. Returns `null` when no route matches or
 * unrelated routes remain tied.
 */
export function resolveObservedRoute(
  definition: { observed_route?: string; group_by?: QueryFlatGroupByClause },
  view: { readonly routes: readonly DescendantFrameRoute[] } | null,
): ObservedRoute | null {
  if (definition.observed_route !== undefined) {
    return parseObservedRoute(definition.observed_route);
  }
  if (view === null) {
    return null;
  }
  const groups = new Set(detectionGroupNames(definition));
  let best: DescendantFrameRoute[] = [];
  for (const route of view.routes) {
    if (route.params.length === 0 || !route.params.every((param) => groups.has(param))) {
      continue;
    }
    const lead = best[0];
    if (lead === undefined || route.params.length > lead.params.length) {
      best = [route];
    } else if (route.params.length === lead.params.length) {
      best.push(route);
    }
  }
  // Drop a tied static subpage when its parent route also matches.
  const [route, second] = best.filter(
    (candidate) => !best.some((other) => candidate.id.startsWith(`${other.id}/`)),
  );
  if (route === undefined || second !== undefined) {
    return null;
  }
  return parseObservedRoute(route.id);
}

/**
 * Builds the `noemata.frame_id` and `noemata.route` values for a route
 * pattern. Placeholders read output columns and use the router's
 * route-segment encoding. Returns an empty object when no frame is
 * selected; each placeholder must name a column of `columns`.
 */
export function observedFrameAttributes(
  build: QueryBuilder,
  observed: ObservedRoute | null,
  columns: readonly string[],
): Record<string, ComposedEmitValue> {
  expectObservedRouteColumns(observed, columns);
  return observedRouteAttributes(build, observed);
}

/**
 * Throws a `DetectionConfigError` when a placeholder of `observed` names a
 * column outside `columns`.
 */
export function expectObservedRouteColumns(
  observed: ObservedRoute | null,
  columns: readonly string[],
): void {
  if (observed === null) {
    return;
  }
  const missing = observedRouteColumns(observed).filter((column) => !columns.includes(column));
  if (missing.length > 0) {
    throw new DetectionConfigError(
      `observed_route "${observed.routeId}" names columns the evaluation does not output: ${missing.join(', ')}.`,
    );
  }
}

/**
 * The `noemata.frame_id` and `noemata.route` values of `observed` without
 * checking the columns its placeholders read (see
 * {@link observedFrameAttributes}); an empty object for `null`.
 */
export function observedRouteAttributes(
  build: QueryBuilder,
  observed: ObservedRoute | null,
): Record<string, ComposedEmitValue> {
  if (observed === null) {
    return {};
  }
  return {
    [ATTR_NOEMATA_FRAME_ID]: { expression: observedFrameIdExpression(build, observed) },
    [ATTR_NOEMATA_ROUTE]: { literal: observed.routeId },
  };
}

const SEGMENT_SEPARATOR = q.cached.string('/');

function observedFrameIdExpression(
  build: QueryBuilder,
  observed: ObservedRoute,
): QueryExpressionNode {
  return build.concat(
    observed.segments.flatMap((segment, index) => [
      ...(index > 0 ? [SEGMENT_SEPARATOR] : []),
      'literal' in segment
        ? build.string(segment.literal)
        : build.encodeRouteSegment(identifyingValue(build, build.ident(segment.column))),
    ]),
  );
}
