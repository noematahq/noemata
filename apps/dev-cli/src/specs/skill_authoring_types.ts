/**
 * Derives the authoritative `@block/*` / `@expr/*` vocabulary from the frames
 * registry and renders it into the `noemata-overview` skill's generated region.
 *
 * The list is the single fact most worth pinning for a frame-editing agent:
 * inventing a type (`@block/markdown`, `@expr/if`) is a top cause of broken
 * frames, and it surfaces only as a detached `RegistryTypeNotRegisteredError` at
 * render time. Enumerating the live registry (rather than hand-maintaining a
 * list) means a newly registered type appears in the skill the next time
 * `gen:skill-docs` runs, and a stale or invented entry fails the `--check` gate.
 * {@link ./generate_skill_docs.ts} wires this to the skill files.
 */

import {
  createBlockRegistry,
  INTERNAL_BLOCK_TYPES,
} from '@noemata/frames/shared/blocks/registry/create_block_registry.ts';
import { createExpressionRegistry } from '@noemata/frames/shared/blocks/registry/create_expression_registry.ts';
import { injectBetweenMarkers } from './skill_markers.ts';

export const TYPES_BEGIN_MARKER = '<!-- BEGIN GENERATED: block-expression-types -->';
export const TYPES_END_MARKER = '<!-- END GENERATED: block-expression-types -->';

/** The registered block and expression type vocabulary, each sorted. */
export interface AuthoringTypes {
  /** Every registered `@block/*` type, sorted. */
  blockTypes: string[];
  /** Every registered `@expr/*` type, sorted. */
  exprTypes: string[];
}

/**
 * The complete `@block/*` and `@expr/*` vocabulary, read from the block and
 * expression registries and sorted for a stable, diff-friendly rendering.
 * Creating the registries only builds their loader maps — no factory is loaded —
 * so this is cheap and free of the block↔expression init-order hazards.
 */
export function collectAuthoringTypes(): AuthoringTypes {
  return {
    blockTypes: createBlockRegistry()
      .types()
      .filter((type) => !INTERNAL_BLOCK_TYPES.has(type))
      .sort(),
    exprTypes: createExpressionRegistry().types().sort(),
  };
}

/** Renders the generated vocabulary body injected between the type markers. */
export function renderAuthoringTypes({ blockTypes, exprTypes }: AuthoringTypes): string {
  return [
    `**Blocks** (${blockTypes.length}) — ${blockTypes.join(', ')}.`,
    '',
    `**Expressions** (${exprTypes.length}) — ${exprTypes.join(', ')}.`,
  ].join('\n');
}

/** Replaces the block/expression type list between the type markers in `skill`. */
export function injectAuthoringTypes(skill: string, body: string): string {
  return injectBetweenMarkers(skill, TYPES_BEGIN_MARKER, TYPES_END_MARKER, body);
}
