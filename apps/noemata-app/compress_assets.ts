import { basename, extname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { constants as zlibConstants, createBrotliCompress, createGzip } from 'node:zlib';
import type { Plugin, ResolvedConfig } from 'vite';

const DEFAULT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.html',
  '.svg',
  '.json',
  '.map',
  '.txt',
  '.xml',
  '.webmanifest',
]);

const DEFAULT_EXCLUDED_NAMES: ReadonlySet<string> = new Set(['index.html']);

/**
 * Where compressed output is kept between builds. Anchored on this file's
 * package rather than the Vite root, which is the browser source directory —
 * a cache there would create a `node_modules` inside `src/`. Under
 * `node_modules` so it is gitignored and per-worktree, like the check caches.
 */
const CACHE_DIR = resolve(import.meta.dirname, 'node_modules/.cache/noemata-compressed-assets');

export interface CompressAssetsOptions {
  /** Skip files smaller than this many bytes. */
  threshold?: number;
  /** Lowercase file extensions (including the dot) to consider for compression. */
  extensions?: ReadonlySet<string>;
  /** File basenames to exclude (matched against `path.basename(file)`). */
  excludedNames?: ReadonlySet<string>;
  /** Brotli quality (0-11). Higher = smaller but slower. Build-time is one-shot. */
  brotliQuality?: number;
  /** Gzip compression level (0-9). */
  gzipLevel?: number;
  /**
   * Directory holding compressed output keyed by source content, so an asset
   * whose bytes are unchanged is copied rather than recompressed. Defaults to
   * `node_modules/.cache/noemata-compressed-assets` in this package.
   */
  cacheDir?: string;
}

/**
 * Emits `.br` and `.gz` siblings next to each compressible asset in the build
 * output, enabling static servers (with `preCompressed`) to serve pre-compressed
 * variants via Accept-Encoding negotiation.
 *
 * `index.html` is excluded by default because the server may inject bootstrap
 * data into it at request time; pre-compressing would either freeze stale data
 * or force a decompress/recompress round-trip.
 */
/**
 * Write `.br` and `.gz` siblings for every compressible file under `outDir`.
 *
 * Separate from the plugin below so the behaviour can be exercised without
 * standing up a Vite config.
 */
export async function compressDirectory(
  outDir: string,
  options: CompressAssetsOptions = {},
): Promise<void> {
  const {
    threshold = 1024,
    extensions = DEFAULT_EXTENSIONS,
    excludedNames = DEFAULT_EXCLUDED_NAMES,
    brotliQuality = 11,
    gzipLevel = 9,
    cacheDir = CACHE_DIR,
  } = options;

  if (!(await directoryExists(outDir))) {
    return;
  }
  const files = await collectFiles(outDir);
  const targets = files.filter((file) => isCompressible(file, extensions, excludedNames));
  await fs.mkdir(cacheDir, { recursive: true });

  await Promise.all(
    targets.map(async (file) => {
      const { size } = await fs.stat(file);
      if (size < threshold) {
        return;
      }
      const digest = await hashFile(file);
      await Promise.all([
        produce(file, `${file}.gz`, cacheDir, `${digest}.g${gzipLevel}.gz`, () =>
          createGzip({ level: gzipLevel }),
        ),
        produce(file, `${file}.br`, cacheDir, `${digest}.b${brotliQuality}.br`, () =>
          createBrotliCompress({
            params: {
              [zlibConstants.BROTLI_PARAM_QUALITY]: brotliQuality,
              [zlibConstants.BROTLI_PARAM_SIZE_HINT]: size,
            },
          }),
        ),
      ]);
    }),
  );
}

/**
 * Emits `.br` and `.gz` siblings next to each compressible asset in the build
 * output, enabling static servers (with `preCompressed`) to serve pre-compressed
 * variants via Accept-Encoding negotiation.
 *
 * `index.html` is excluded by default because the server may inject bootstrap
 * data into it at request time; pre-compressing would either freeze stale data
 * or force a decompress/recompress round-trip.
 */
export function compressAssets(options: CompressAssetsOptions = {}): Plugin {
  let resolvedConfig: ResolvedConfig | undefined;

  return {
    name: 'noemata:compress-assets',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      resolvedConfig = config;
    },
    async closeBundle() {
      if (!resolvedConfig) {
        return;
      }
      await compressDirectory(resolve(resolvedConfig.root, resolvedConfig.build.outDir), options);
    },
  };
}

function isCompressible(
  file: string,
  extensions: ReadonlySet<string>,
  excludedNames: ReadonlySet<string>,
): boolean {
  if (file.endsWith('.gz') || file.endsWith('.br')) {
    return false;
  }
  if (excludedNames.has(basename(file))) {
    return false;
  }
  return extensions.has(extname(file).toLowerCase());
}

async function collectFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        return collectFiles(full);
      }
      if (entry.isFile()) {
        return [full];
      }
      return [];
    }),
  );
  return nested.flat();
}

/**
 * Write `destination` from the cache when `source`'s bytes have been compressed
 * with these settings before, otherwise compress once and keep the result.
 *
 * Most of the output is stable across builds — the largest asset by far is a
 * WebAssembly binary from a dependency, and brotli at quality 11 spends ~9s on
 * it every time. The key is the source digest plus the codec setting, so a
 * changed asset or a changed quality misses and recompresses.
 */
async function produce(
  source: string,
  destination: string,
  store: string,
  cacheName: string,
  createTransform: () => NodeJS.ReadWriteStream,
): Promise<void> {
  const cached = join(store, cacheName);
  if (await copyIfPresent(cached, destination)) {
    return;
  }
  await compressOne(source, destination, createTransform());
  // Populate the cache through a temporary so a concurrent build never observes
  // a half-written entry as a hit.
  const staging = `${cached}.${process.pid}.tmp`;
  try {
    await fs.copyFile(destination, staging);
    await fs.rename(staging, cached);
  } catch {
    // A cache that cannot be written is not a build failure.
    await fs.rm(staging, { force: true });
  }
}

/** Copy `cached` onto `destination`, reporting whether it existed. */
async function copyIfPresent(cached: string, destination: string): Promise<boolean> {
  try {
    await fs.copyFile(cached, destination);
    return true;
  } catch {
    return false;
  }
}

/** SHA-256 of a file's bytes, streamed so a large asset is never held in memory. */
async function hashFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

async function compressOne(
  source: string,
  destination: string,
  transform: NodeJS.ReadWriteStream,
): Promise<void> {
  await pipeline(createReadStream(source), transform, createWriteStream(destination));
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    const stat = await fs.stat(path);
    return stat.isDirectory();
  } catch {
    return false;
  }
}
