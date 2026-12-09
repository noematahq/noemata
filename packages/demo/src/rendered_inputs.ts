import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { CHART_PIN_FILE, SHOP_DIR } from './shop_files.ts';

/** Path relative to `shop/` → SHA-256 of the file's contents. */
export type RenderedInputs = Record<string, string>;

/** Digests `chart.json` and every `values*.yaml` under `shop/`. */
export async function digestRenderInputs(): Promise<RenderedInputs> {
  const names = (await readdir(SHOP_DIR))
    .filter((name) => name.startsWith('values') && name.endsWith('.yaml'))
    .sort();
  const files = [path.basename(CHART_PIN_FILE), ...names];
  const entries = await Promise.all(
    files.map(async (name) => {
      const contents = await readFile(path.join(SHOP_DIR, name));
      return [name, createHash('sha256').update(contents).digest('hex')] as const;
    }),
  );
  return Object.fromEntries(entries);
}
