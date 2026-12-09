import path from 'node:path';
import type { DemoProfileName } from '@noemata/demo/profiles.ts';
import { resolveVendoredPackageDir } from '../integrations/package_dir.ts';

/** The `@noemata/demo` package: bundled beside the CLI, or the workspace package from source. */
export const DEMO_PACKAGE = '@noemata/demo';

export interface DemoPackagePaths {
  /** The kustomize overlay for the k3d cluster. */
  readonly localOverlay: string;
  /** The rendered shop manifest of a profile. */
  readonly shopManifest: (profile: DemoProfileName) => string;
  /** The authored shop frames, copied into the project's `@frames/`. */
  readonly frames: string;
}

export function demoPackagePaths(): DemoPackagePaths {
  const root = resolveVendoredPackageDir(DEMO_PACKAGE);
  return {
    localOverlay: path.join(root, 'k8s', 'local'),
    shopManifest: (profile) => path.join(root, 'shop', 'rendered', `${profile}.yaml`),
    frames: path.join(root, 'frames'),
  };
}
