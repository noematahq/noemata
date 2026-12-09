import { TEMPLATE_KINDS } from '@noemata/frames-schema/templates/template_kinds.ts';
import type { TemplateKind } from '@noemata/frames-schema/templates/templates_definition.ts';
import { TemplateParameterError } from './template_parameter_error.ts';

const TEMPLATE_KIND_SEGMENTS = Object.values(TEMPLATE_KINDS).map(({ segment }) => `/${segment}/`);

/**
 * Parses a `kind` template ref into its normalized form, file path, and name.
 * Throws {@link TemplateParameterError} when the ref has no file part or name.
 */
export function parseTemplateRef(
  ref: string,
  kind: TemplateKind,
): { ref: string; fileId: string; name: string } {
  const normalized = normalizeTemplateRef(ref, kind);
  const marker = `#/${TEMPLATE_KINDS[kind].segment}/`;
  const index = normalized.lastIndexOf(marker);
  if (index <= 0 || normalized.length === index + marker.length) {
    throw new TemplateParameterError(
      `Invalid ${kind} template ref "${ref}"; expected "<path>#<name>" or "<path>${marker}<name>".`,
    );
  }
  return {
    ref: normalized,
    fileId: normalized.slice(0, index),
    name: normalized.slice(index + marker.length),
  };
}

/**
 * Map every accepted ref form to the canonical registry key.
 *
 *   `#/block/X` / `#/expr/X`        →  unchanged (canonical local)
 *   `<file>#/block/X`              →  unchanged (canonical cross-file)
 *   `<file>#X`                     →  `<file>#/<kind>/X`
 *
 * Every reader of a template ref shares this grammar, including the readers
 * that resolve refs outside the registry, such as capture's local-template
 * inlining. The module imports no runtime code and no schema, so a document
 * class can read a ref without loading the block runtime.
 */
export function normalizeTemplateRef(ref: string, kind: TemplateKind): string {
  const kindSegment = TEMPLATE_KINDS[kind].segment;
  const hashIdx = ref.indexOf('#');
  if (hashIdx === -1) {
    return ref;
  }
  const tail = ref.slice(hashIdx + 1);
  if (TEMPLATE_KIND_SEGMENTS.some((segment) => tail.startsWith(segment))) {
    return ref;
  }
  return `${ref.slice(0, hashIdx)}#/${kindSegment}/${tail}`;
}
