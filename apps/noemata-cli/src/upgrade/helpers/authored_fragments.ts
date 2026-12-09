import { parse, type JSONPath, type ParseError } from 'jsonc-parser';
import type { File } from '@noemata/cwd/file_system';
import { escapePointerSegment, unescapePointerSegment } from '@noemata/cwd/json';
import { replaceCellSources } from '@noemata/frames/shared/blocks/nodes/blocks/md/markdown_cells.ts';
import {
  analyzeFragments,
  type FragmentOccurrence,
} from '@noemata/frames/shared/document/fragment_analysis.ts';
import { isFileOfKind, overlayKindOf } from '@noemata/frames-store/file_kinds.ts';
import { AuthoredFileError } from './authored_file_error.ts';
import {
  editAuthoredJSON,
  editJSONText,
  isObject,
  withText,
  type SetAuthoredProperty,
} from './authored_json.ts';

/** An authored fragment at its source path. */
type AuthoredFragment = FragmentOccurrence & { path: [...JSONPath, string] };

/** A literal Markdown text at its source path. */
interface MarkdownText {
  path: [...JSONPath, string];
  text: string;
}

/**
 * Visits authored fragments children first, preserving expression and view-literal payloads.
 *
 * The visit includes the fragments in Markdown `block` cells: the cells of a
 * literal `@block/md` text, of a workflow `guide`, and of a `.md` file. Each
 * cell is edited as its own JSON document, so `path` and `set` are relative to
 * the cell. Cells that are not valid JSON stay unchanged. An
 * `AuthoredFileError` thrown for a cell is reported at the Markdown text.
 */
export function editAuthoredFragments(
  file: File,
  visit: (fragment: AuthoredFragment, set: SetAuthoredProperty) => void,
): File {
  /**
   * Edits the Markdown texts of `root`, then visits its fragments. Fragments
   * are analyzed again after a Markdown edit, so a visitor that moves a
   * `@block/md` input moves the edited text.
   */
  const editFragments = (root: unknown, set: SetAuthoredProperty, workflows: boolean) => {
    let fragments = fragmentsOf(root);
    let edited = false;
    for (const { path, text } of markdownTexts(root, fragments, workflows)) {
      const next = editMarkdownCells(text, path);
      if (next !== text) {
        set(path, next);
        edited = true;
      }
    }
    if (edited) {
      fragments = fragmentsOf(root);
    }
    // Child edits must finish before a parent renames or moves their containing property.
    for (const fragment of fragments.reverse()) {
      visit(fragment, set);
    }
  };

  /** Returns `text` with the fragments of its `block` cells edited. */
  const editMarkdownCells = (text: string, path: JSONPath): string => {
    if (!text.includes('```') && !text.includes('~~~')) {
      return text;
    }
    return replaceCellSources(text, (cell) => {
      if (cell.lang !== 'block') {
        return null;
      }
      const errors: ParseError[] = [];
      const root: unknown = parse(cell.source, errors, { allowTrailingComma: true });
      if (errors.length > 0) {
        // The cell reports its syntax error where it renders.
        return null;
      }
      try {
        const edited = editJSONText(
          cell.source,
          root,
          (cellRoot, set) => editFragments(cellRoot, set, false),
          file.path,
        );
        return edited === cell.source ? null : edited;
      } catch (error) {
        if (AuthoredFileError.is(error)) {
          throw new AuthoredFileError(file, path, `in a block cell: ${error.detail}`, {
            cause: error,
          });
        }
        throw error;
      }
    });
  };

  if (file.path.endsWith('.md') && 'string' in file.contents) {
    return withText(file, editMarkdownCells(file.contents.string, []));
  }
  const workflows =
    isFileOfKind(file.path, 'workflows') || overlayKindOf(file.path)?.kind === 'workflows';
  return editAuthoredJSON(file, (root, set) => editFragments(root, set, workflows));
}

/** The fragments of `root` outside data positions and view literals. */
function fragmentsOf(root: unknown): AuthoredFragment[] {
  return [...analyzeFragments(root).occurrences()].flatMap((fragment) => {
    if (fragment.dataDepth > 0) {
      return [];
    }
    const pointer =
      fragment.site === fragment.fragment
        ? fragment.pointer
        : fragment.pointer.slice(0, -(escapePointerSegment(fragment.key).length + 1));
    const path = authoredObjectPath(root, pointer);
    return path === null ? [] : [{ ...fragment, path: [...path, fragment.key] }];
  });
}

/**
 * The literal Markdown texts of `root`: `@block/md` inputs, and in a workflows
 * file the `guide` of each workflow, as a string or as the `text` of
 * `{ text, extend }`.
 */
function markdownTexts(
  root: unknown,
  fragments: readonly AuthoredFragment[],
  workflows: boolean,
): MarkdownText[] {
  const texts: MarkdownText[] = [];
  const add = (input: unknown, path: [...JSONPath, string]) => {
    if (typeof input === 'string') {
      texts.push({ path, text: input });
    } else if (isObject(input) && typeof input.text === 'string') {
      texts.push({ path: [...path, 'text'], text: input.text });
    }
  };
  for (const { key, input, path } of fragments) {
    if (key === '@block/md') {
      add(input, path);
    }
  }
  if (workflows && isObject(root) && isObject(root.workflows)) {
    for (const [name, workflow] of Object.entries(root.workflows)) {
      if (isObject(workflow)) {
        add(workflow.guide, ['workflows', name, 'guide']);
      }
    }
  }
  return texts;
}

/** Resolves an object's source pointer, excluding opaque view literals. */
function authoredObjectPath(root: unknown, pointer: string): JSONPath | null {
  const path: JSONPath = [];
  let value = root;
  for (const segment of pointer === ''
    ? []
    : pointer.slice(1).split('/').map(unescapePointerSegment)) {
    if (Array.isArray(value)) {
      const index = Number(segment);
      path.push(index);
      value = value[index];
    } else if (isObject(value)) {
      const declarations =
        (path.length === 1 && ['resources', 'workflows', 'connectors'].includes(String(path[0]))) ||
        (path.length === 2 && path[0] === 'templates');
      if (!declarations && Object.keys(value).length === 1 && Object.hasOwn(value, 'literal')) {
        return null;
      }
      path.push(segment);
      value = value[segment];
    }
  }
  return path;
}
