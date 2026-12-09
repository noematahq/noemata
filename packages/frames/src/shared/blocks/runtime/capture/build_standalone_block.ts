import { parse as parseJsonc, type ParseError } from 'jsonc-parser';
import { isFileOfKind } from '@noemata/frames-store/file_kinds.ts';
import { isPrimitive } from '@noemata/std-types/primitive.ts';
import type { Timerange, TimerangeInput } from '@noemata/std/timerange/timerange_types.ts';
import { isNowBound, isRelativeTimerange } from '@noemata/std/timerange/timerange_utils.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { filterToContextFilter } from '@noemata/frames/shared/blocks/nodes/blocks/context/context_filter.ts';
import { type ContextFilter } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_filter.ts';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { BLOCK_CONTEXT } from '@noemata/frames/shared/blocks/runtime/node.ts';
import { type AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { replaceCellSources } from '../../nodes/blocks/md/markdown_cells.ts';
import { normalizeTemplateRef } from '../../../templates/template_ref.ts';
import {
  readUseRef,
  templateRefFile,
  templateUseForKey,
} from '../../../templates/walk_use_refs.ts';
import { resolveTemplateParameters } from '../../../templates/resolve_template_parameters.ts';
import { filterSQL, type Filter } from '../filter_context.ts';
import { applyOperator } from '../../nodes/expressions/apply_operator.ts';
import type { Engine } from '../engine.ts';
import type { NodeCaptureTemplates } from './local_templates.ts';
import type { NodeCapture, NodeCaptureRead } from './node_capture.ts';
import { sanitizeJSONValue, type SanitizedJSONValue } from './sanitize_json_value.ts';

/**
 * How a standalone block snapshots (or doesn't) the state it depended on.
 *
 * - `authoring` (the default) — copying a block to another dashboard or frame.
 *   Relative time windows keep their date-math bounds and resolve again after
 *   paste. Crossing-edge bindings and computed edges retain their declaring
 *   expressions, so the copy stays live. If an expression cannot be recovered,
 *   the copy uses a value seed. Private templates are inlined. The paste
 *   destination supplies ambient filters.
 * - `notebook` — copying into a notebook. State is snapshotted at its current
 *   value: the time window pins to absolute ISO bounds; writable bindings seed
 *   the on-screen value as writable `@expr/state`. Computed edges use
 *   read-only `@expr/literal` values, so the copy survives frame page changes.
 *   Private templates are inlined, so the copy survives page and template
 *   edits. Enabled ambient filters become the context's `filters` option.
 * - `agent` — preparing the block for an agent to run. The copy stores the
 *   time range, writable bindings, enabled filters, and local templates as
 *   `notebook` mode does. Computed edges retain their declaring expressions
 *   so the agent can evaluate them. An edge without a recoverable expression
 *   uses its current value.
 */
export type StandaloneBlockMode = 'authoring' | 'notebook' | 'agent';

export interface StandaloneBlockOptions {
  mode?: StandaloneBlockMode;
}

export interface StandaloneBlock {
  /**
   * The generated block: the captured fragment, embedded (via the
   * `withBlock` shorthand) in one flat synthesized `@block/context` preamble
   * that re-establishes its crossing edges — `frame` and `timerange` as
   * top-level options, context bindings in `extend`. The bare fragment when
   * it was already self-contained.
   */
  block: AbstractBlock;
  /** Human-readable notes about anything the copy could not carry along. */
  warnings: string[];
}

/**
 * Generates a standalone, human-editable block from a {@link NodeCapture}.
 * The generated block contains the captured fragment and, when needed, one
 * synthesized `@block/context` preamble. The preamble stores the borrowed
 * frame view by reference, the ambient time window and active filters in the
 * `frame`, `timerange`, and `filters` options, and crossing-edge bindings in
 * `extend`. The `mode` determines which values are snapshotted (see
 * {@link StandaloneBlockMode}). Internal reads need no preamble because their
 * declarations are inside the fragment.
 *
 * The preamble relies on two `@block/context` behaviors. An authored `extend`
 * key overrides a same-named frame param seed, preserving a captured binding
 * that shadows a route param such as a `@block/foreach` row field. The `timerange`
 * option seeds a writable value, so a timerange picker in the copy keeps its
 * setter.
 */
export function buildStandaloneBlock(
  capture: NodeCapture,
  options?: StandaloneBlockOptions,
): StandaloneBlock {
  const mode: StandaloneBlockMode = options?.mode ?? 'authoring';
  const warnings: string[] = [];

  const carried: Record<string, unknown> = {};
  for (const read of capture.reads) {
    if (read.scope !== 'external') {
      continue;
    }
    const entry = toExtendEntry(read, warnings, mode);
    if (entry !== undefined) {
      carried[read.key] = entry;
    }
  }
  // A carried expression can reference local templates like the fragment.
  const extend = inlineLocalTemplates(carried, capture.localTemplates, warnings) as Record<
    string,
    unknown
  >;

  // Authoring leaves ambient filters to the paste destination's own scope.
  const filters = mode === 'authoring' ? [] : toContextFilters(capture.filters ?? [], warnings);

  const contextProps: Record<string, unknown> = {
    // The captured frame id is already segment-encoded, so it travels as the
    // frame id form; the route form would encode it again.
    ...(capture.frame && { frame: { frame_id: capture.frame.frameId } }),
    ...(capture.timerange && {
      timerange: toTimerangeInput(capture.timerange, mode !== 'authoring'),
    }),
    ...(filters.length > 0 && { filters }),
    ...(Object.keys(extend).length > 0 && { extend }),
  };

  // No clone needed: `capture.fragment` is already detached from the source
  // document, and the transform rebuilds every container it returns.
  const fragment = inlineLocalTemplates(
    capture.fragment,
    capture.localTemplates,
    warnings,
  ) as AbstractBlock;
  if (Object.keys(contextProps).length === 0) {
    return { block: fragment, warnings };
  }
  return {
    block: {
      [BLOCK_CONTEXT]: { ...contextProps, ...asShorthandChild(fragment, '@block/', 'block') },
    } as AbstractBlock,
    warnings,
  };
}

/**
 * Converts enabled filters to the authored `filters` option. Filters without
 * a supported authored form or a JSON-compatible value are omitted with a
 * warning.
 */
function toContextFilters(filters: readonly Filter[], warnings: string[]): ContextFilter[] {
  const authored: ContextFilter[] = [];
  for (const filter of filters) {
    if (filter.disabled === true) {
      continue;
    }
    const converted = filterToContextFilter(filter);
    const sanitized = converted === undefined ? undefined : sanitizeJSONValue(converted);
    if (
      sanitized === undefined ||
      sanitized.value === undefined ||
      sanitized.converted.length > 0 ||
      sanitized.dropped.length > 0
    ) {
      warnings.push(
        `The active filter "${filter.label ?? filterSQL(filter)}" cannot be written as an ` +
          'authored filter and was left out.',
      );
      continue;
    }
    authored.push(sanitized.value as ContextFilter);
  }
  return authored;
}

/** A generated {@link StandaloneBlock} together with the capture it was built from. */
export interface CapturedStandaloneBlock extends StandaloneBlock {
  capture: NodeCapture;
}

/**
 * Captures the block rendered at `nodeId` as a standalone block. Returns
 * `null` when the node has no authored source.
 */
export function captureStandaloneBlock(
  engine: Engine,
  nodeId: string,
  options?: StandaloneBlockOptions,
): CapturedStandaloneBlock | null {
  const capture = engine.captureNode(nodeId);
  if (!capture) {
    return null;
  }
  return { ...buildStandaloneBlock(capture, options), capture };
}

/**
 * The authored `extend` entry for one external read, per {@link
 * StandaloneBlockMode}.
 *
 * Converts an external read to its authored `extend` entry for the selected
 * mode. Returns `undefined` when no value or expression can be serialized.
 * Unsupported values are omitted with a warning.
 */
function toExtendEntry(
  read: NodeCaptureRead,
  warnings: string[],
  mode: StandaloneBlockMode,
): unknown {
  const carriesExpression = mode === 'authoring' || (mode === 'agent' && read.kind === 'computed');
  if (carriesExpression && read.expression !== undefined) {
    // Authored expressions pass through untouched; a synthesized entry
    // (e.g. a `@block/foreach` row literal) may hold runtime values that need
    // the same per-field JSON coercion as peeked values.
    const sanitized = sanitizeJSONValue(read.expression);
    if (sanitized.value !== undefined) {
      warnAdjusted(read.key, sanitized, warnings);
      return sanitized.value;
    }
  }
  if (mode !== 'authoring' && read.expression !== undefined && !read.value?.available) {
    // A cold computed source carried only as an upstream dependency of a
    // frozen edge; the notebook copy freezes that edge to a literal, so this
    // read is unreferenced and needs nothing.
    return undefined;
  }
  if (!read.value?.available) {
    warnings.push(
      `The value for context key "${read.key}" was not available at capture time; ` +
        'the copied block may not be self-contained.',
    );
    return undefined;
  }
  const sanitized = sanitizeJSONValue(read.value.current);
  if (sanitized.value === undefined) {
    warnings.push(`The value for context key "${read.key}" is not serializable and was dropped.`);
    return undefined;
  }
  warnAdjusted(read.key, sanitized, warnings);
  if (mode === 'authoring') {
    warnings.push(
      `The declaration for context key "${read.key}" could not be recovered; ` +
        'the copy seeds its current value and will not stay live.',
    );
  }
  const value = sanitized.value;
  if (read.kind === 'computed') {
    return { '@expr/literal': value };
  }
  if (isPrimitive(value) || (Array.isArray(value) && value.every(isPrimitive))) {
    return value;
  }
  return { '@expr/state': { defaults: value } };
}

/** One warning listing what {@link sanitizeJSONValue} had to adjust, if anything. */
function warnAdjusted(key: string, sanitized: SanitizedJSONValue, warnings: string[]): void {
  const { converted, dropped } = sanitized;
  if (converted.length === 0 && dropped.length === 0) {
    return;
  }
  const notes = [
    ...(converted.length > 0 ? [`converted ${converted.join(', ')} to a JSON equivalent`] : []),
    ...(dropped.length > 0 ? [`dropped non-serializable ${dropped.join(', ')}`] : []),
  ];
  warnings.push(`Adjusted the captured value of context key "${key}": ${notes.join('; ')}.`);
}

/**
 * Serialize a captured {@link Timerange} into the authored `timerange`
 * option (`@block/context` seeds it writably, so a picker in the copy keeps
 * working). A relative range keeps its date-math bounds unless pinned,
 * omitting a `to` that denotes "now" (the authored default); absolute and
 * pinned ranges freeze to ISO bounds.
 */
function toTimerangeInput(value: Timerange, pin: boolean): TimerangeInput {
  if (!pin && isRelativeTimerange(value)) {
    return { from: value.from, ...(!isNowBound(value.to) && { to: value.to }) };
  }
  return { from: new Date(value.start).toISOString(), to: new Date(value.end).toISOString() };
}

/**
 * Embed a single-key fragment as a `withBlock` / `withExpression` shorthand
 * property — the concise, idiomatic authored form — falling back to the
 * explicit `slot` property when the node isn't a single `prefix`-typed key.
 */
function asShorthandChild(node: unknown, prefix: string, slot: string): Record<string, unknown> {
  if (node !== null && typeof node === 'object' && !Array.isArray(node)) {
    const entries = Object.entries(node);
    if (entries.length === 1 && entries[0]![0].startsWith(prefix)) {
      return { [entries[0]![0]]: entries[0]![1] };
    }
  }
  return { [slot]: node };
}

/** Inline private helpers in every copy mode; shared library references remain portable. */
function inlineLocalTemplates(
  fragment: unknown,
  templates: NodeCaptureTemplates,
  warnings: string[],
): unknown {
  const transform = (node: unknown, stack: string[]): unknown => {
    if (Array.isArray(node)) {
      return node.map((item) => transform(item, stack));
    }
    if (node === null || typeof node !== 'object') {
      return node;
    }
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === '@expr/literal') {
        result[key] = value;
        continue;
      }
      if (key === '@block/md') {
        const rewrite = (text: string) =>
          replaceCellSources(text, (cell) => {
            if (cell.lang !== 'block') {
              return null;
            }
            const errors: ParseError[] = [];
            const block: unknown = parseJsonc(cell.source, errors);
            if (errors.length > 0) {
              return null;
            }
            const replaced = transform(block, stack);
            return JSON.stringify(replaced) === JSON.stringify(block)
              ? null
              : JSON.stringify(replaced, null, 2);
          });
        if (typeof value === 'string') {
          result[key] = rewrite(value);
          continue;
        }
        if (
          value !== null &&
          typeof value === 'object' &&
          'text' in value &&
          typeof value.text === 'string'
        ) {
          result[key] = transform({ ...value, text: rewrite(value.text) }, stack);
          continue;
        }
      }
      const kind = templateUseForKey(key)?.kind ?? null;
      const replacement =
        kind !== null ? resolveUseReplacement(kind, value, templates, warnings, stack) : null;
      if (replacement === null) {
        result[key] = transform(value, stack);
        continue;
      }
      const substituted = transform(replacement.node, [...stack, replacement.ref]);
      const [substitutedKey, substitutedValue] = Object.entries(
        substituted as Record<string, unknown>,
      )[0]!;
      // Colliding with the use key itself is fine — that's the slot being
      // replaced (e.g. a template body that is itself a cross-file use).
      if (
        substitutedKey !== key &&
        (substitutedKey in result || substitutedKey in (node as Record<string, unknown>))
      ) {
        warnings.push(
          `Could not inline template "${replacement.ref}": its "${substitutedKey}" key collides ` +
            'with a sibling property at the use site.',
        );
        result[key] = value;
        continue;
      }
      result[substitutedKey] = substitutedValue;
    }
    return result;
  };
  return transform(fragment, []);
}

/**
 * The single-key node a local use site substitutes to, or `null` (with a
 * warning where appropriate) when the site must stay a ref.
 */
function resolveUseReplacement(
  kind: 'block' | 'expression',
  input: unknown,
  templates: NodeCaptureTemplates,
  warnings: string[],
  stack: string[],
): { ref: string; node: object } | null {
  const raw = readUseRef(input);
  if (raw === undefined || !raw.includes('#')) {
    return null;
  }
  const ref = normalizeTemplateRef(raw, kind);
  const definition = templates[ref];
  if (!definition) {
    const fileId = templateRefFile(ref);
    if (fileId === null || !isFileOfKind(fileId, 'templates')) {
      warnings.push(
        `Could not capture private template "${ref}"; the copy requires its defining file.`,
      );
    }
    return null;
  }
  if (stack.includes(ref)) {
    warnings.push(`Could not inline template "${ref}": it references itself.`);
    return null;
  }
  const call = Array.isArray(input) ? input[1] : input;
  const params = typeof call === 'string' ? undefined : (call as { params?: unknown }).params;
  const supplied = (params ?? {}) as Record<string, unknown>;
  if (Object.values(supplied).some(isExpression)) {
    warnings.push(
      `Template "${ref}" retains caller-scope parameter expressions and requires its defining file.`,
    );
    return null;
  }
  const resolved =
    'reference' in definition
      ? supplied
      : resolveTemplateParameters(
          definition.partial.parameters,
          supplied,
          kind === 'block' ? 'Block' : 'Expression',
        );
  let template = structuredClone(
    'reference' in definition ? definition.reference : definition.partial.template,
  ) as object;
  const paramEntries = Object.entries(resolved);
  const explicitSource = Array.isArray(input)
    ? input[0]
    : input !== null && typeof input === 'object' && 'from' in input
      ? input.from
      : undefined;
  // Defaults and resolved literal arguments remain data even when expression-shaped.
  const extend = Object.fromEntries(
    paramEntries.map(([key, value]) => [key, { '@expr/literal': value }]),
  );
  if (paramEntries.length > 0) {
    template =
      kind === 'block'
        ? { [BLOCK_CONTEXT]: { extend, ...asShorthandChild(template, '@block/', 'block') } }
        : { '@expr/context': { extend, ...asShorthandChild(template, '@expr/', 'expression') } };
  }
  return {
    ref,
    node:
      kind === 'expression' && explicitSource !== undefined
        ? applyOperator(template as AbstractExpression, explicitSource as Expression)
        : template,
  };
}
