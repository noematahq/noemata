import path from 'node:path';
import { CORE_PACK_ID, ROOT_LAYER_PACK_ID } from '@noemata/frames/shared/store/core_packs.ts';
import { resolveVendoredPackageDir } from '../integrations/package_dir.ts';
import { VENDORED_PACKAGE } from '../integrations/vendored.ts';
import { getCliVersion } from '../version.ts';
import { shippedPackDir } from './frame_pack_paths.ts';
import type { FramePackInstallEntry } from './install_frame_packs.ts';

/** Returns install entries for the CLI-shipped core pack in `@frames/@core/` and `@frames/+/`. */
export function corePackEntries(): FramePackInstallEntry[] {
  const source = path.join(resolveVendoredPackageDir(VENDORED_PACKAGE), 'core');
  const units: ReadonlyArray<readonly [id: string, name: string, icon: string]> = [
    [CORE_PACK_ID, 'Noemata core', 'layers'],
    [ROOT_LAYER_PACK_ID, 'Noemata core inherited routes', 'git-branch'],
  ];
  return units.map(([id, name, icon]) => ({
    integrationId: id,
    version: getCliVersion(),
    packDir: shippedPackDir(id),
    integrationName: name,
    integrationIcon: icon,
    pack: { dir: path.join(source, shippedPackDir(id)) },
  }));
}
