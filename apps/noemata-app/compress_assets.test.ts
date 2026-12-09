import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compressDirectory } from './compress_assets.ts';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** A build output directory holding one compressible asset, plus a cache dir. */
function createBuild(content: string): { outDir: string; cacheDir: string; asset: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noemata-compress-'));
  roots.push(root);
  const outDir = path.join(root, 'out');
  const cacheDir = path.join(root, 'cache');
  fs.mkdirSync(outDir);
  const asset = path.join(outDir, 'app.js');
  fs.writeFileSync(asset, content);
  return { outDir, cacheDir, asset };
}

describe('compressAssets', () => {
  it('emits variants that decompress back to the source', async () => {
    // Repetitive but past the 1 KiB threshold.
    const content = 'export const value = 1;\n'.repeat(200);
    const { outDir, cacheDir, asset } = createBuild(content);

    await compressDirectory(outDir, { cacheDir });

    expect(brotliDecompressSync(fs.readFileSync(`${asset}.br`)).toString()).toBe(content);
    expect(gunzipSync(fs.readFileSync(`${asset}.gz`)).toString()).toBe(content);
  });

  it('reuses the cached result for unchanged bytes and recompresses changed ones', async () => {
    const content = 'export const value = 1;\n'.repeat(200);
    const { outDir, cacheDir, asset } = createBuild(content);
    await compressDirectory(outDir, { cacheDir });

    const cachedNames = fs.readdirSync(cacheDir).sort();
    // Two entries: one per codec, keyed by the source digest.
    expect(cachedNames).toHaveLength(2);

    // A second build over identical bytes must add no new cache entries.
    fs.rmSync(`${asset}.br`);
    fs.rmSync(`${asset}.gz`);
    await compressDirectory(outDir, { cacheDir });
    expect(fs.readdirSync(cacheDir).sort()).toEqual(cachedNames);
    expect(brotliDecompressSync(fs.readFileSync(`${asset}.br`)).toString()).toBe(content);

    // Changed bytes key differently, so the cache grows and the output follows.
    const changed = 'export const value = 2;\n'.repeat(200);
    fs.writeFileSync(asset, changed);
    await compressDirectory(outDir, { cacheDir });
    expect(fs.readdirSync(cacheDir)).toHaveLength(4);
    expect(brotliDecompressSync(fs.readFileSync(`${asset}.br`)).toString()).toBe(changed);
  });
});
