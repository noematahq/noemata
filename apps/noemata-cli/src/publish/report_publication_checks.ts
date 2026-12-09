import fs from 'node:fs/promises';
import path from 'node:path';
import * as clack from '@clack/prompts';
import type {
  PublicationCheckReport,
  PublicationIssue,
} from '@noemata/deployment/publication/validate_publication.ts';
import type { ValidationDiagnostic } from '@noemata/frames/shared/store/validation_diagnostics.ts';
import { formatDiagnostics } from '../validate/format_diagnostics.ts';

export interface ReportPublicationChecksOptions {
  /** The project directory, which issue paths are relative to. */
  workspace: string;
  /** Appended to the summary when the report contains errors. */
  remedy: string;
  /**
   * Workspace paths whose validated contents differ from the file on disk,
   * such as files an upgrade migrated. Their findings name the file and the
   * JSON pointer, because the line and column refer to the validated contents.
   */
  staged: ReadonlySet<string>;
}

/**
 * Prints publication diagnostics before resource installation, grouped by
 * file. Findings in unchanged files on disk include the absolute path, line,
 * column, and source excerpt when available. Findings in staged files include
 * the absolute path and JSON pointer. Findings for files absent from disk use
 * their workspace path.
 */
export async function reportPublicationChecks(
  report: PublicationCheckReport,
  options: ReportPublicationChecksOptions,
): Promise<void> {
  const issues = [...report.issues].sort(
    (a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.column - b.column,
  );
  const paths = [...new Set(issues.map((issue) => issue.path))];
  const onDisk = new Set(
    (
      await Promise.all(
        paths.map(async (file) =>
          (await isFile(path.resolve(options.workspace, file))) ? [file] : [],
        ),
      )
    ).flat(),
  );
  const locate = ({ path: file, line, column, pointer }: ValidationDiagnostic): string => {
    if (!onDisk.has(file)) {
      return `${file}:${line}:${column}`;
    }
    const absolute = path.resolve(options.workspace, file);
    if (options.staged.has(file)) {
      return `${absolute} (upgraded)${pointer === null ? '' : ` ${pointer}`}`;
    }
    return `${absolute}:${line}:${column}`;
  };
  for (const block of formatDiagnostics(diagnosticsOf(issues, 'warning'), locate)) {
    clack.log.warn(block);
  }
  for (const block of formatDiagnostics(diagnosticsOf(issues, 'error'), locate)) {
    clack.log.error(block);
  }
  if (report.ok) {
    return;
  }
  const count = issues.filter((issue) => issue.severity === 'error').length;
  clack.log.error(
    `${count} validation issue${count === 1 ? '' : 's'} — nothing was published. ${options.remedy}`,
  );
}

function diagnosticsOf(
  issues: readonly PublicationIssue[],
  severity: PublicationIssue['severity'],
): ValidationDiagnostic[] {
  return issues
    .filter((issue) => issue.severity === severity)
    .map(({ target, path, line, column, pointer, message, snippet }) => ({
      id: target,
      path,
      line,
      column,
      pointer,
      message,
      snippet,
    }));
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}
