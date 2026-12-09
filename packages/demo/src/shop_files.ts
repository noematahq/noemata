import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DemoProfileName } from './profiles.ts';

/** The `shop/` directory of this package in the source tree. */
export const SHOP_DIR = fileURLToPath(new URL('../shop/', import.meta.url));

/** The pinned chart: repository, name, version, release and namespace. */
export interface ChartPin {
  readonly repo: string;
  readonly chart: string;
  readonly version: string;
  readonly release: string;
  readonly namespace: string;
}

export const CHART_PIN_FILE = path.join(SHOP_DIR, 'chart.json');

/** The values files `helm template` layers for the local cluster, in order. */
export function localShopValuesFiles(profile: DemoProfileName): string[] {
  return ['values.yaml', 'values.local.yaml', `values.profile.${profile}.yaml`].map((name) =>
    path.join(SHOP_DIR, name),
  );
}

export function renderedShopManifest(profile: DemoProfileName): string {
  return path.join(SHOP_DIR, 'rendered', `${profile}.yaml`);
}

/** Records the digest of every input the rendered manifests were produced from. */
export const RENDERED_INPUTS_FILE = path.join(SHOP_DIR, 'rendered', 'inputs.json');
