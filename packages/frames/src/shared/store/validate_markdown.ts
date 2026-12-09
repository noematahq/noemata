import { escapePointerSegment } from '@noemata/cwd/json';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { markdownFrameLinks } from '../blocks/nodes/blocks/md/frame_links.ts';
import { markdownCells } from '../blocks/nodes/blocks/md/markdown_cells.ts';
import { analyzeFragments } from '../document/fragment_analysis.ts';
import { NotebookCellDocument, type SourceDocument } from '../document/source_document.ts';
import { collectSchemaIssues } from './collect_schema_issues.ts';
import type { DocumentIssue } from './frame_store_errors.ts';
import { parseFrameId } from './frame_id.ts';
import { findMissingLinkParams } from './link_target.ts';
import { formatDynamicSegment } from './route_segment.ts';
import { matchRoute, type RouteTrie } from './route_trie.ts';
import { literalRouteIds, validateFrameLinks } from './validate_links.ts';

let blockValidator: ReturnType<typeof createValidatorFromSchema> | null = null;

/** Literal Markdown text in `value` and the JSON pointer of each text. */
function* markdownTexts(value: unknown): Generator<{ text: string; pointer: string }> {
  for (const { key, input, pointer, dataDepth } of analyzeFragments(value).occurrences()) {
    if (key !== '@block/md' || dataDepth > 0) {
      continue;
    }
    const site = `${pointer}/${escapePointerSegment('@block/md')}`;
    if (typeof input === 'string') {
      yield { text: input, pointer: site };
    } else if (isPlainObject(input) && typeof input.text === 'string') {
      yield { text: input.text, pointer: `${site}/text` };
    }
  }
  yield* markdownGuides(value);
}

/**
 * Yields each Markdown workflow guide with its JSON pointer and, for a
 * `{ text, extend }` guide, the names bound by `extend`. String guide links
 * may use route params from the frame that renders them.
 */
function* markdownGuides(
  value: unknown,
): Generator<{ text: string; pointer: string; bound: ReadonlySet<string> | null }> {
  const workflows = isPlainObject(value) ? value.workflows : undefined;
  if (!isPlainObject(workflows)) {
    return;
  }
  for (const [name, workflow] of Object.entries(workflows)) {
    const guide = isPlainObject(workflow) ? workflow.guide : undefined;
    const pointer = `/workflows/${escapePointerSegment(name)}/guide`;
    if (typeof guide === 'string') {
      yield { text: guide, pointer, bound: null };
    } else if (
      isPlainObject(guide) &&
      typeof guide.text === 'string' &&
      isPlainObject(guide.extend)
    ) {
      yield {
        text: guide.text,
        pointer: `${pointer}/text`,
        bound: new Set([...WORKFLOW_GUIDE_CONTEXT_NAMES, ...Object.keys(guide.extend)]),
      };
    }
  }
}

/**
 * Context names that workflow guide links may use without an `extend` binding.
 */
const WORKFLOW_GUIDE_CONTEXT_NAMES = ['workflow_ref', 'instance_key'];

/**
 * Returns a `link_param_missing` issue for each unbound `{Name}` placeholder
 * in a `{ text, extend }` guide link. `workflow_ref` and `instance_key` are
 * available without an `extend` binding. String guide links may use route
 * params from the frame that renders them, so this check skips string guides.
 */
function guideLinkPlaceholderIssues(value: unknown): DocumentIssue[] {
  const issues: DocumentIssue[] = [];
  for (const { text, pointer, bound } of markdownGuides(value)) {
    if (bound === null) {
      continue;
    }
    for (const target of markdownFrameLinks(text)) {
      for (const placeholder of findMissingLinkParams(target, bound)) {
        issues.push({
          kind: 'link_param_missing',
          message: `Frame link "${target}" has no extend binding for ${formatDynamicSegment(placeholder)}`,
          pointer,
        });
      }
    }
  }
  return issues;
}

/**
 * Returns the routes that the Markdown in `document` names: `frame:` links,
 * `frame` cell attributes, and the literal route references of `block` cells,
 * including Markdown nested in a cell. A cell that is not valid JSON names none.
 */
export function* markdownRouteIds(
  document: Pick<SourceDocument<unknown>, 'path' | 'definition'>,
): Generator<string> {
  for (const { text } of markdownTexts(document.definition)) {
    yield* markdownFrameLinks(text);
    for (const cell of markdownCells(text)) {
      if (typeof cell.meta.frame === 'string') {
        yield cell.meta.frame;
      }
      if (cell.lang !== 'block') {
        continue;
      }
      let cellDocument: NotebookCellDocument;
      try {
        cellDocument = NotebookCellDocument.fromText(cell.source, { path: document.path });
      } catch {
        continue;
      }
      try {
        yield* literalRouteIds(cellDocument);
        yield* markdownRouteIds(cellDocument);
      } finally {
        cellDocument.dispose();
      }
    }
  }
}

/**
 * Returns issues for invalid JSON, schema errors, and missing routes in
 * `block` cells, `frame` cell attributes, and `frame:` links. The Markdown
 * comes from `@block/md`, workflow guides, and Markdown nested in a cell.
 * Issues identify the Markdown text or cell that contains the problem. A
 * `{ text, extend }` guide gets a `link_param_missing` issue when a link
 * placeholder is neither an `extend` key, `workflow_ref`, nor `instance_key`.
 */
export function markdownIssues(
  document: Pick<SourceDocument<unknown>, 'path' | 'definition'>,
  trie: RouteTrie,
  sectionRouteIds: ReadonlySet<string>,
): DocumentIssue[] {
  const issues: DocumentIssue[] = guideLinkPlaceholderIssues(document.definition);
  for (const { text, pointer } of markdownTexts(document.definition)) {
    for (const target of markdownFrameLinks(text)) {
      if (!resolvesToRoute(target, trie, sectionRouteIds)) {
        issues.push({
          kind: 'link_target_not_found',
          message: `Frame link "${target}" does not resolve to a frame`,
          pointer,
        });
      }
    }
    markdownCells(text).forEach((cell, index) => {
      const at = (issue: DocumentIssue): DocumentIssue => ({
        ...issue,
        message: `Block cell ${index + 1}${issue.pointer === '' ? '' : ` at ${issue.pointer}`}: ${issue.kind === 'json_syntax' ? issue.message.replace(/^The file/, 'The cell') : issue.message}`,
        pointer,
      });
      const frame = cell.meta.frame;
      if (typeof frame === 'string' && !resolvesToRoute(frame, trie, sectionRouteIds)) {
        issues.push(
          at({
            kind: 'link_target_not_found',
            message: `Cell frame "${frame}" does not resolve to a frame`,
            pointer: '',
          }),
        );
      }
      if (cell.lang !== 'block') {
        return;
      }
      let cellDocument: NotebookCellDocument;
      try {
        cellDocument = NotebookCellDocument.fromText(cell.source, { path: document.path });
      } catch {
        issues.push(at({ kind: 'json_syntax', message: 'The cell is empty', pointer: '' }));
        return;
      }
      try {
        blockValidator ??= createValidatorFromSchema(blockSchema, { $id: 'Block' });
        const cellIssues = collectSchemaIssues(cellDocument, blockValidator);
        if (cellIssues.length === 0) {
          cellIssues.push(
            ...validateFrameLinks(cellDocument, trie, sectionRouteIds),
            ...markdownIssues(cellDocument, trie, sectionRouteIds),
          );
        }
        issues.push(...cellIssues.map(at));
      } finally {
        cellDocument.dispose();
      }
    });
  }
  return issues;
}

function resolvesToRoute(
  frameId: string,
  trie: RouteTrie,
  sectionRouteIds: ReadonlySet<string>,
): boolean {
  return sectionRouteIds.has(frameId) || matchRoute(trie, parseFrameId(frameId)) !== null;
}
