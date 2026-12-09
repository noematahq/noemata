import { escapePointerSegment } from '@noemata/cwd/json';
import { lowerConnection } from '@noemata/frames-schema/workflows/workflow_then.ts';
import type { TemplateUseInput } from '@noemata/frames-schema/templates/use_template_input_schema.ts';
import { analyzeFragments } from '../document/fragment_analysis.ts';
import { templateUseForKey } from '../templates/walk_use_refs.ts';
import {
  dataContext,
  declarationContext,
  mapContext,
  stepsContext,
  unknownContext,
  valueContext,
  type AuthoredContext,
  type MaterializationServices,
} from '../document/authored_context.ts';
import type { DetectionKind } from './detection/detection_runtime_settings.ts';

function lowerConnections(value: unknown, services: MaterializationServices): unknown {
  const lower = (connection: unknown, pointer: string): unknown => {
    if (
      typeof connection !== 'string' &&
      !(
        connection !== null &&
        typeof connection === 'object' &&
        !Array.isArray(connection) &&
        'ref' in connection
      )
    ) {
      return connection;
    }
    const fragment: Record<string, unknown> =
      '@expr/connect' in lowerConnection(connection as TemplateUseInput)
        ? { '@expr/connect': services.rewriteConnect(connection) }
        : { '@expr/use': services.rewriteUse(connection) };
    services.registerFragment(fragment, pointer);
    return fragment;
  };
  const pointer = `${services.pointer}/then`;
  if (
    typeof value === 'string' ||
    (value !== null && typeof value === 'object' && 'ref' in value)
  ) {
    return lower(value, pointer);
  }
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => key.startsWith('@expr/'))
  ) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([name, connection]) => [
      name,
      lower(connection, `${pointer}/${escapePointerSegment(name)}`),
    ]),
  );
}

function normalizeAttachments(
  value: Record<string, unknown>,
  services: MaterializationServices,
): void {
  if ('then' in value) {
    value.then = lowerConnections(value.then, services);
  }
}

/** Normalizes a detector's attachments and resolves its `observed_route`. */
function normalizeDetector(
  value: Record<string, unknown>,
  services: MaterializationServices,
): void {
  normalizeAttachments(value, services);
  if (typeof value.observed_route === 'string') {
    value.observed_route = services.resolveRelativeId(
      value.observed_route,
      `${services.pointer}/observed_route`,
    );
  }
}

/**
 * A detector body. Options such as `window` and `alert.for`, and nested query
 * levels in `from`, accept expressions. A `then` ref or bare name lowers to an
 * expression during materialization.
 */
const detectorContext: AuthoredContext = declarationContext(
  {},
  { fallback: valueContext, materialized: normalizeDetector },
);

const detectors = {
  extract: detectorContext,
  threshold: detectorContext,
  appears: detectorContext,
  disappears: detectorContext,
  value_change: detectorContext,
  changes: detectorContext,
  burn_rate: detectorContext,
} satisfies Record<DetectionKind, AuthoredContext>;

/** What a workflow runs: a step list, or a detection under `detect` or one of its kinds. */
const executeContext: AuthoredContext = declarationContext(
  { ...detectors, detect: declarationContext(detectors), steps: stepsContext },
  {
    materialized(value, services) {
      for (const { key, pointer, dataDepth } of analyzeFragments(value).occurrences(
        services.pointer,
      )) {
        if (dataDepth > 0 || !templateUseForKey(key)?.lazy) {
          continue;
        }
        services.reportIssue({
          kind: 'workflow_lazy_template',
          message:
            'A workflow cannot use @block/use_lazy or @expr/use_lazy. Use @block/use or @expr/use.',
          pointer,
        });
      }
    },
  },
);

/**
 * A guide with `{ use }` loads a template lazily, and its parameters accept
 * expressions. A guide with `{ text, extend }` resolves relative refs in the
 * text's `block` cells against the workflow file; `extend` holds expressions.
 */
const guideContext: AuthoredContext = declarationContext(
  { extend: valueContext, use: valueContext },
  {
    fallback: dataContext,
    materialized(value, services) {
      if ('use' in value) {
        services.resolveDeclaredUse(value, 'block', true);
      } else if (typeof value.text === 'string') {
        value.text = services.resolveMarkdown(value.text, `${services.pointer}/text`);
      }
    },
  },
);

/** One workflow declaration: configuration, a `use` or an `execute`, and attachments. */
const workflowContext: AuthoredContext = declarationContext(
  { execute: executeContext, guide: guideContext, then: valueContext, use: unknownContext },
  {
    fallback: dataContext,
    materialized(value, services) {
      if ('use' in value) {
        services.resolveDeclaredUse(value, 'entry', false);
      }
      if (typeof value.guide === 'string') {
        value.guide = services.resolveMarkdown(value.guide, `${services.pointer}/guide`);
      }
      normalizeAttachments(value, services);
    },
  },
);

/** Named workflow declarations, including overrides, in workflows files. */
export const workflowsContext: AuthoredContext = mapContext(workflowContext);

/** The body of a workflow template: an `execute` of its own. */
export const workflowTemplateContext: AuthoredContext = declarationContext({
  execute: executeContext,
});
