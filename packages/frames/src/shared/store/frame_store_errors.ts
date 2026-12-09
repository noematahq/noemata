import type { JSONDocument } from '@noemata/cwd/json';
import type { SourceLocatableDocument } from '../document/source_document.ts';
import type { ResourceIssueKind } from '../db/resources/resource_issues.ts';
import { locateDocumentIssue } from './locate_document_issue.ts';
import type { RouteLayoutConflict } from './route_trie.ts';
import { formatDynamicSegment } from './route_segment.ts';

/** An entry of a frame's `view.imports`. */
export interface FrameImportSite {
  document: SourceLocatableDocument;
  /** JSON pointer of the import, `/view/imports/<id>`. */
  pointer: string;
}

/**
 * The requested frame id does not resolve to any file in the workspace.
 */
export class FrameNotFoundError extends Error {
  readonly id: string;
  /**
   * The frame whose `view.imports` names the missing frame, and the pointer of
   * that import, or `null` when the missing frame was requested directly.
   */
  readonly importedBy: FrameImportSite | null;

  constructor(id: string, options?: ErrorOptions & { importedBy?: FrameImportSite }) {
    super(`Frame "${id}" not found`, options);
    this.name = 'FrameNotFoundError';
    this.id = id;
    this.importedBy = options?.importedBy ?? null;
  }

  static is(value: unknown): value is FrameNotFoundError {
    return value instanceof FrameNotFoundError;
  }
}

/**
 * A frame file exists but could not be read or parsed. The original
 * failure is preserved in `cause`.
 */
export class FrameLoadError extends Error {
  readonly id: string;
  readonly path: string;

  constructor(id: string, path: string, options: ErrorOptions) {
    super(`Failed to load frame "${id}" at "${path}"`, options);
    this.name = 'FrameLoadError';
    this.id = id;
    this.path = path;
  }

  static is(value: unknown): value is FrameLoadError {
    return value instanceof FrameLoadError;
  }
}

/**
 * A `*.page.json` resolved at a route with no frame in its chain to borrow a
 * view from (neither a frame at its own id nor an ancestor frame). The page has
 * nothing to render against. Surfaced offline as a `page_no_view` validation
 * issue; this is the runtime counterpart when a page is rendered directly.
 */
export class PageViewSourceError extends Error {
  readonly id: string;
  readonly path: string;

  constructor(id: string, path: string, options?: ErrorOptions) {
    super(`Page "${id}" at "${path}" has no frame in its route chain to render against`, options);
    this.name = 'PageViewSourceError';
    this.id = id;
    this.path = path;
  }

  static is(value: unknown): value is PageViewSourceError {
    return value instanceof PageViewSourceError;
  }
}

/**
 * An overlay (`*.frame.overrides.json`, `*.page.overrides.json`,
 * `*.templates.overrides.json`) exists with no base file to layer onto. An overlay
 * customizes a shipped document; with nothing beneath it there is nothing to
 * merge, so it is a validation error rather than a silent no-op (design §6.2).
 */
export class OverlayBaseMissingError extends Error {
  readonly overlayPath: string;
  readonly basePath: string;

  constructor(overlayPath: string, basePath: string, options?: ErrorOptions) {
    super(`Overlay "${overlayPath}" has no base file "${basePath}" to layer onto`, options);
    this.name = 'OverlayBaseMissingError';
    this.overlayPath = overlayPath;
    this.basePath = basePath;
  }

  static is(value: unknown): value is OverlayBaseMissingError {
    return value instanceof OverlayBaseMissingError;
  }
}

/**
 * A file that a published pack manifest lists holds other contents than the
 * pack installed. `overlayPath` is the file's overlay path, or `null` when its
 * kind takes no overlay.
 */
export class PackFileModifiedError extends Error {
  readonly path: string;
  readonly integrationId: string;
  readonly overlayPath: string | null;

  constructor(path: string, integrationId: string, overlayPath: string | null) {
    super(
      `"${path}" differs from the file that pack "${integrationId}" installed. ` +
        (overlayPath === null
          ? 'Revert the edit.'
          : `Revert the edit and make the change in "${overlayPath}".`),
    );
    this.name = 'PackFileModifiedError';
    this.path = path;
    this.integrationId = integrationId;
    this.overlayPath = overlayPath;
  }

  static is(value: unknown): value is PackFileModifiedError {
    return value instanceof PackFileModifiedError;
  }
}

/** A file that a published pack manifest lists is missing from the workspace. */
export class PackFileMissingError extends Error {
  readonly path: string;
  readonly integrationId: string;

  constructor(path: string, integrationId: string) {
    super(`"${path}", which pack "${integrationId}" installed, is missing. Restore the file.`);
    this.name = 'PackFileMissingError';
    this.path = path;
    this.integrationId = integrationId;
  }

  static is(value: unknown): value is PackFileMissingError {
    return value instanceof PackFileMissingError;
  }
}

/** The view of a route was requested without values for its `{Name}` segments. */
export class UnboundRouteParamsError extends Error {
  readonly routeId: string;
  /** The names of the `{Name}` segments with no value. */
  readonly params: readonly string[];

  constructor(routeId: string, params: readonly string[], options?: ErrorOptions) {
    super(
      `The route "${routeId}" needs a value for ${params.map(formatDynamicSegment).join(', ')}, and none was supplied`,
      options,
    );
    this.name = 'UnboundRouteParamsError';
    this.routeId = routeId;
    this.params = params;
  }

  static is(value: unknown): value is UnboundRouteParamsError {
    return value instanceof UnboundRouteParamsError;
  }
}

/** A workflow's host route has params with no values. */
export class WorkflowViewParameterizedError extends Error {
  readonly workflowRef: string;
  readonly frameDocumentId: string;
  /** The route params with no value, by column. */
  readonly params: readonly string[];

  constructor(
    workflowRef: string,
    frameDocumentId: string,
    params: readonly string[],
    options?: ErrorOptions,
  ) {
    super(WorkflowViewParameterizedError.describe(workflowRef, frameDocumentId, params), options);
    this.name = 'WorkflowViewParameterizedError';
    this.workflowRef = workflowRef;
    this.frameDocumentId = frameDocumentId;
    this.params = params;
  }

  /** The message alone, for a validation issue that needs no thrown error. */
  static describe(workflowRef: string, frameDocumentId: string, params: readonly string[]): string {
    return `Workflow "${workflowRef}" uses frame "${frameDocumentId}", whose route requires values for ${params.join(', ')}. Workflows cannot use a route with unbound params. Place the workflow in a value folder such as "services/redis/" for "services/{ServiceName}", or beside an unparameterized frame with \`group_by\` set to the entity column.`;
  }

  static is(value: unknown): value is WorkflowViewParameterizedError {
    return value instanceof WorkflowViewParameterizedError;
  }
}

/** A workflow file path conflicts with a `{Name}` folder. */
export class RouteLayoutError extends Error {
  readonly path: string;

  constructor(conflict: RouteLayoutConflict, options?: ErrorOptions) {
    super(RouteLayoutError.describe(conflict), options);
    this.name = 'RouteLayoutError';
    this.path = conflict.path;
  }

  /** The message alone, for a validation issue that needs no thrown error. */
  static describe({ kind, routeId, path }: RouteLayoutConflict): string {
    const indexPath = path.replace(/\.((?:frame|page|workflows)\.json)$/, '/index.$1');
    return kind === 'dynamic_segment_file'
      ? `"${path}" uses a {Name} segment as a filename. Move it to "${indexPath}".`
      : `"${path}" conflicts with the {Name} folder for "${routeId}". Move it to "${indexPath}".`;
  }

  static is(value: unknown): value is RouteLayoutError {
    return value instanceof RouteLayoutError;
  }
}

type FrameValidationIssueKind =
  | 'json_syntax'
  | 'schema'
  | 'template_configure'
  | 'missing_ref_target'
  | 'local_dependency'
  | 'route_ambiguous_dynamic'
  | 'route_duplicate_frame'
  | 'route_duplicate_page'
  | 'route_nested_inherited'
  | 'route_dynamic_segment_file'
  | 'route_flat_instance_file'
  | 'page_no_view'
  | 'page_introduces_param'
  | 'default_child_not_found'
  | 'section_shadowed_by_route'
  | 'tab_section_not_found'
  | 'param_not_in_path'
  | 'segment_not_declared'
  | 'param_duplicate_in_chain'
  | 'param_shadows_host'
  | 'param_duplicate_name'
  | 'frame_reference'
  | 'link_target_not_found'
  | 'link_param_missing'
  | 'sql_text_interpolation'
  | 'view_alias_captures_physical_table'
  | 'view_measure_unlowerable'
  | 'view_undeclared_column'
  | 'view_scalar_placeholder'
  | 'view_resolution'
  | 'workflow_parameterized_view'
  | 'workflow_name_conflict'
  | 'workflow_duplicate_name'
  | 'workflow_template'
  | 'workflow_lazy_template'
  | 'workflow_schedule'
  | 'stale_override_entry'
  | ResourceIssueKind;

/** A document validation issue and its JSON pointer. */
export interface DocumentIssue {
  kind: FrameValidationIssueKind;
  message: string;
  /**
   * RFC 6901 JSON pointer into the checked document where the issue
   * applies. Empty string for issues that apply to the whole document.
   */
  pointer: string;
}

/** A document validation issue with its source file and position. */
export interface FrameValidationIssue extends DocumentIssue {
  /**
   * Workspace path of the file that holds the issue. For a merged base ⊕
   * overlay document, this is the overlay when the pointer resolves there, and
   * the base otherwise.
   */
  path: string;
  /** 1-based line of the pointer's node in {@link path}, or 1 when the pointer has no node. */
  line: number;
  /** 1-based column of the pointer's node in {@link path}, or 1 when the pointer has no node. */
  column: number;
  /** Source lines around the pointer's node, or `null` when no excerpt applies. */
  snippet: string | null;
}

/**
 * Reports schema errors and local semantic conflicts with each issue's source
 * file, line, and column.
 *
 * `snippets: false` omits every source excerpt, for files whose contents may
 * hold credentials.
 */
export class FrameValidationError extends Error {
  /** The frame id, page id, or workspace path under which validation reports the error. */
  readonly id: string;
  readonly issues: readonly FrameValidationIssue[];

  constructor(
    id: string,
    document: SourceLocatableDocument,
    issues: readonly DocumentIssue[],
    { snippets = true }: { snippets?: boolean } = {},
  ) {
    const located = issues.map((issue) => locateDocumentIssue(document, issue, snippets));
    const header = `"${document.path}" failed validation:`;
    super(`${header}\n${located.map(formatIssue).join('\n\n')}`);
    this.name = 'FrameValidationError';
    this.id = id;
    this.issues = located;
  }

  static is(value: unknown): value is FrameValidationError {
    return value instanceof FrameValidationError;
  }
}

function formatIssue(issue: FrameValidationIssue): string {
  const head = `  - ${issue.path}:${issue.line}:${issue.column} ${issue.pointer || '/'}: ${issue.message}`;
  return issue.snippet === null ? head : `${head}\n${issue.snippet}`;
}

/** A parsed file, or a document that reports the parse error of its source files. */
type SyntaxCheckedDocument = Pick<JSONDocument<unknown>, 'syntaxError'>;

/**
 * The parse error of the source as a validation issue, or `[]` when the source
 * is strict JSON. The runtime document parser accepts comments and trailing
 * commas, and authored documents must be strict JSON, so every document
 * validator reports this issue with its schema issues.
 */
export function jsonSyntaxIssues(document: SyntaxCheckedDocument): DocumentIssue[] {
  const error = document.syntaxError();
  if (error === null) {
    return [];
  }
  const message = {
    jsonc: 'Comments and trailing commas are not supported',
    incomplete: 'The file ends before its JSON value is complete',
    invalid: 'The file is not valid JSON',
  }[error.kind];
  return [{ kind: 'json_syntax', message: `${message} (${error.detail})`, pointer: '' }];
}

/**
 * Throws a {@link FrameValidationError} for the file at `path` when the source
 * of `document` is not strict JSON. A document that fails to parse holds only
 * the part of the value before the error, so a listing of its entries is
 * incomplete.
 */
export function assertJSONSyntax(
  path: string,
  document: SyntaxCheckedDocument & SourceLocatableDocument,
): void {
  const issues = jsonSyntaxIssues(document);
  if (issues.length > 0) {
    throw new FrameValidationError(path, document, issues);
  }
}

/**
 * Whether the source of `document` is incomplete or invalid JSON. The document
 * then holds only the part of the value that the parser recovered. A check of
 * that partial value reports issues that are not in the file.
 */
export function holdsPartialValue(document: SyntaxCheckedDocument): boolean {
  const error = document.syntaxError();
  return error !== null && error.kind !== 'jsonc';
}
