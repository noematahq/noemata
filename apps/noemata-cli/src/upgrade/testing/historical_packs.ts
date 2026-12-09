import { createHash } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { schemaFileFor } from '@noemata/frames-store/file_kinds.ts';
import { installFramePacks, type FramePackInstallEntry } from '../../init/install_frame_packs.ts';
import { syncPackFiles } from '../../init/sync_pack_files.ts';

/** Reconstructs the schema stamps and manifest layout used by the selected historical installers. */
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
        integrationId: string;
        version?: string;
        schemaVersion?: number;
        files: { path: string; sha256: string }[];
      };
      if (version < 12) {
        delete manifest.version;
        delete manifest.schemaVersion;
        await Promise.all(
          manifest.files.map(async (file) => {
            const roots = [pack.pack.dir, ...(pack.pack.overlays ?? [])].toReversed();
            let contents: Buffer | null = null;
            for (const root of roots) {
              try {
                contents = await readFile(join(root, file.path));
                break;
              } catch (error) {
                if (!(
                  typeof error === 'object' &&
                  error !== null &&
                  'code' in error &&
                  error.code === 'ENOENT'
                )) {
                  throw error;
                }
              }
            }
            if (contents === null) {
              throw new Error(`Missing historical source: ${pack.packDir}/${file.path}`);
            }
            const destination = join(workspace, '@frames', pack.packDir, file.path);
            const schema = schemaFileFor(file.path);
            // The October 12 installer stamped frame/page/workflow/resource files; October 19 stamped every authored kind.
            const stamped =
              version >= 10 || /\.(frame|page|workflows|resources)\.json$/.test(file.path);
            if (schema !== null && stamped) {
              const { $schema: _schema, ...rest } = JSON.parse(contents.toString('utf8')) as Record<
                string,
                unknown
              >;
              contents = Buffer.from(
                `${JSON.stringify({ $schema: relative(dirname(destination), join(workspace, '.data/schemas', schema)), ...rest }, null, 2)}\n`,
              );
            }
            await writeFile(destination, contents);
            file.sha256 = createHash('sha256').update(contents).digest('hex');
          }),
        );
      } else {
        manifest.schemaVersion = version;
      }
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      await rm(join(workspace, '@frames', pack.packDir, '.pack.json'), { force: true });
    }),
  );
  if (version >= 12) {
    await syncPackFiles(workspace);
  }
}
