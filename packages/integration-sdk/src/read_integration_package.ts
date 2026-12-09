import fsp from 'node:fs/promises';
import path from 'node:path';
import { type IntegrationPackage, parseIntegrationPackage } from './manifest.ts';

/** Read and validate the `package.json` of the integration package rooted at `packageDir`. */
export async function readIntegrationPackage(packageDir: string): Promise<IntegrationPackage> {
  const raw = await fsp.readFile(path.join(packageDir, 'package.json'), 'utf-8');
  return parseIntegrationPackage(JSON.parse(raw) as unknown);
}
