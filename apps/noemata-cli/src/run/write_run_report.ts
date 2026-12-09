import fsp from 'node:fs/promises';
import path from 'node:path';
import { RUNS_DIR, STATE_DIR } from '../project/project_paths.ts';
import type { RunReport } from './run_report.ts';

/**
 * Relative directory for default reports. File layers omit state files from
 * workspace listings.
 */
const REPORT_DIR = path.join(STATE_DIR, RUNS_DIR);

export interface WriteRunReportOptions {
  report: RunReport;
  /** Where the default report path is rooted. */
  projectDir: string;
  /** The process's working directory, which the reported path is made relative to. */
  cwd: string;
  /** `--out`, resolved against {@link cwd}. Absent, a timestamped default is used. */
  out: string | undefined;
}

/**
 * Write the JSON report and return a path that can be opened as printed:
 * relative to the process's cwd when the file is under it, absolute otherwise.
 *
 * The report lives under the *project*, which is often not where the command
 * was run from — a project-relative path would then name a file that isn't
 * there.
 */
export async function writeRunReport(options: WriteRunReportOptions): Promise<string> {
  const { report, projectDir, cwd, out } = options;

  const target = out
    ? path.resolve(cwd, out)
    : path.join(projectDir, REPORT_DIR, defaultReportName(report));

  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.writeFile(target, `${JSON.stringify(report, null, 2)}\n`, 'utf-8');

  const relative = path.relative(cwd, target);
  return relative.startsWith('..') || path.isAbsolute(relative) ? target : relative;
}

/** `<route-with-slashes-flattened>-<compact ISO timestamp>.json`. */
function defaultReportName(report: RunReport): string {
  const slug = report.routeId.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  const stamp = new Date(report.startedAt).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  return `${slug || 'frame'}-${stamp}.json`;
}
