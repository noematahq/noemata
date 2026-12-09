import type { FrameParam } from '@noemata/frames-schema/document/frame_definition.ts';

type FrameParamIssueKind = 'required_missing' | 'type_mismatch' | 'unknown';

/** Source location of a parameter validation issue. */
export interface FrameParamSource {
  /** Workspace path of the document the pointer is relative to. */
  documentPath: string;
  /** RFC 6901 JSON pointer to the offending node (e.g. `/scope/params/ServiceName`). */
  pointer: string;
  /** 1-based line of the node, when resolvable. */
  line?: number;
  /** 1-based column of the node, when resolvable. */
  column?: number;
}

export interface FrameParamIssue {
  /** Name of the param with the issue. */
  name: string;
  kind: FrameParamIssueKind;
  message: string;
  /** Source location of the param, when available. */
  source?: FrameParamSource;
}

/** Checks declared param values and optionally reports undeclared keys. */
export function validateFrameParamValues(
  declared: readonly FrameParam[],
  provided: Record<string, unknown>,
  options: { rejectUnknown?: boolean } = {},
): FrameParamIssue[] {
  const issues: FrameParamIssue[] = [];
  const declaredNames = new Set(declared.map((param) => param.name));

  if (options.rejectUnknown) {
    for (const key of Object.keys(provided)) {
      if (!declaredNames.has(key)) {
        issues.push({ name: key, kind: 'unknown', message: `Unknown parameter "${key}"` });
      }
    }
  }

  for (const { name } of declared) {
    const value = provided[name];
    if (value === undefined) {
      issues.push({
        name,
        kind: 'required_missing',
        message: `Required parameter "${name}" is not set`,
      });
      continue;
    }
    if (typeof value !== 'string') {
      issues.push({
        name,
        kind: 'type_mismatch',
        message: `Parameter "${name}" must be a string, but is ${typeof value}`,
      });
    }
  }

  return issues;
}

/**
 * Enrich validation issues with a {@link FrameParamSource} via a per-issue
 * resolver. Kept separate from {@link validateFrameParamValues} so the
 * validator stays document-agnostic; callers that hold the source documents
 * (route resolution, frame composition) supply the lookup. Issues the
 * resolver can't place (e.g. an `unknown` key whose origin isn't in scope)
 * pass through unchanged.
 */
export function attachParamSources(
  issues: readonly FrameParamIssue[],
  resolve: (issue: FrameParamIssue) => FrameParamSource | undefined,
): FrameParamIssue[] {
  return issues.map((issue) => {
    const source = resolve(issue);
    return source ? { ...issue, source } : issue;
  });
}

/** Render one issue, appending its source pointer on a second line when known. */
function formatIssue(issue: FrameParamIssue): string {
  const head = `  - ${issue.message}`;
  if (!issue.source) {
    return head;
  }
  const { documentPath, pointer, line } = issue.source;
  const at =
    line === undefined ? `${documentPath} (${pointer})` : `${documentPath}:${line} (${pointer})`;
  return `${head}\n    at ${at}`;
}

/**
 * Raised when a frame is rendered/imported with invalid param values
 * (a required param missing, a type mismatch, or — for closed param sets
 * — an unknown key). User-actionable: the UI surfaces the bad params, with
 * a {@link FrameParamSource} pointer per issue when the caller resolved one.
 */
export class FrameParamError extends Error {
  readonly id: string;
  readonly issues: readonly FrameParamIssue[];

  constructor(id: string, issues: readonly FrameParamIssue[], options?: ErrorOptions) {
    const body = issues.map(formatIssue).join('\n');
    super(`Invalid parameters for frame "${id}":\n${body}`, options);
    this.name = 'FrameParamError';
    this.id = id;
    this.issues = issues;
  }

  static is(value: unknown): value is FrameParamError {
    return value instanceof FrameParamError;
  }
}
