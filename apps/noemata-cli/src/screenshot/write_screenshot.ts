import fsp from 'node:fs/promises';
import path from 'node:path';
import { SCREENSHOTS_DIR, STATE_DIR } from '../project/project_paths.ts';

/**
 * Relative directory for default screenshots. File layers omit state files
 * from workspace listings.
 */
const SCREENSHOT_DIR = path.join(STATE_DIR, SCREENSHOTS_DIR);

export interface WriteScreenshotOptions {
  image: Buffer;
  /** Route the capture is of, for the default filename. */
  routeId: string;
  /** Where the default path is rooted. */
  projectDir: string;
  /** The process's working directory, which the reported path is made relative to. */
  cwd: string;
  /** `--out`, resolved against {@link cwd}. Absent, a timestamped default is used. */
  out: string | undefined;
  /** Capture time, for the default filename. */
  capturedAt: Date;
}

/**
 * Write the PNG and return a path that can be opened as printed: relative to
 * the process's cwd when the file is under it, absolute otherwise.
 *
 * Mirrors `writeRunReport` — the screenshot lives under the *project*, which is
 * often not where the command was run from, so a project-relative path would
 * name a file that isn't there.
 */
export async function writeScreenshot(options: WriteScreenshotOptions): Promise<string> {
  const { image, routeId, projectDir, cwd, out, capturedAt } = options;

  const target = out
    ? path.resolve(cwd, out)
    : path.join(projectDir, SCREENSHOT_DIR, defaultScreenshotName(routeId, capturedAt));

  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.writeFile(target, image);

  const relative = path.relative(cwd, target);
  return relative.startsWith('..') || path.isAbsolute(relative) ? target : relative;
}

/** `<route-with-slashes-flattened>-<compact ISO timestamp>.png`. */
function defaultScreenshotName(routeId: string, capturedAt: Date): string {
  const slug = routeId.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  const stamp = capturedAt.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  return `${slug || 'frame'}-${stamp}.png`;
}
