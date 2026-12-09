import fsp from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scalarMeasure } from '@noemata/frames/shared/view/measure/measure_scalars.ts';
import { pathToFrameDocumentId } from '@noemata/frames-store/get_frame_paths.ts';
import { createMemoryFrameStore } from '@noemata/frames/shared/testing/frame_fixture.ts';
import {
  isMeasureLowerable,
  validateViewMeasures,
} from '@noemata/frames/shared/view/measure/validate_measures.ts';
import { listPackFrameDirs } from './pack_dirs.ts';

/**
 * The document kinds a pack installs, mirroring the allow-list in
 * `install_frame_packs.ts`. Reading every `.json` instead would put files a real
 * workspace never holds — the packs' raw OTLP samples — in front of the check.
 */
const PACK_EXTENSIONS = ['.frame.json', '.page.json', '.templates.json', '.workflows.json'];

/** Every authored pack document, keyed by the path it installs to. */
async function readPackFiles(): Promise<Record<string, string>> {
  const files: Record<string, string> = {};

  async function walk(dir: string, workspaceDir: string): Promise<void> {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    await Promise.all(
      entries.map(async (entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          return walk(full, `${workspaceDir}/${entry.name}`);
        }
        if (PACK_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
          files[`${workspaceDir}/${entry.name}`] = await fsp.readFile(full, 'utf-8');
        }
      }),
    );
  }

  await Promise.all(
    Object.entries(listPackFrameDirs()).map(([pack, framesDir]) =>
      // Published pack names may already include the `@` scope prefix.
      walk(framesDir, `@frames/${pack.startsWith('@') ? pack : `@${pack}`}`),
    ),
  );
  return files;
}

/** Check that every shipped pack measure validates and lowers against its compiled view. */

describe('shipped pack measures', () => {
  it('compiles every declared measure onto a table that can lower it', async () => {
    const files = await readPackFiles();
    const store = await createMemoryFrameStore(files);
    const views = await Promise.all(
      Object.keys(files)
        .filter((filePath) => filePath.endsWith('.frame.json'))
        .map(async (filePath) => {
          const frameDocumentId = pathToFrameDocumentId(filePath);
          return {
            frameDocumentId,
            view: await store.getViewNode(frameDocumentId),
          };
        }),
    );

    const findings: string[] = [];
    let measures = 0;
    for (const { frameDocumentId, view } of views) {
      for (const issue of validateViewMeasures(view)) {
        findings.push(`${frameDocumentId}${issue.pointer}: ${issue.message}`);
      }
      for (const [table, viewRelation] of view.relations) {
        for (const [name, scalar] of viewRelation.scalars) {
          const measure = scalarMeasure(scalar);
          if (measure === undefined) {
            continue;
          }
          measures += 1;
          if (!isMeasureLowerable(viewRelation, name, measure)) {
            findings.push(
              `${frameDocumentId} /view/tables/${table}: measure "${name}" is not lowerable`,
            );
          }
        }
      }
    }

    expect(findings).toEqual([]);
    // A pack that stopped declaring any would pass an empty check silently.
    expect(measures).toBeGreaterThan(0);
  });
});
