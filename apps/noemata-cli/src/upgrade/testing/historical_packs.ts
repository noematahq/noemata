import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { installFramePacks, type FramePackInstallEntry } from '../../init/install_frame_packs.ts';
import { syncPackFiles } from '../../init/sync_pack_files.ts';

/** Installs `packs` with the schema version its historical installer recorded in each manifest. */
export async function installHistoricalPacks(
  packs: FramePackInstallEntry[],
  workspace: string,
  version: number,
) {
  await installFramePacks(packs, workspace, { report: false });
  await Promise.all(
    packs.map(async (pack) => {
      const manifestPath = join(workspace, '.data/packs', pack.packDir, '.pack.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
        schemaVersion?: number;
      };
      manifest.schemaVersion = version;
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      await rm(join(workspace, '@frames', pack.packDir, '.pack.json'), { force: true });
    }),
  );
  await syncPackFiles(workspace);
}
