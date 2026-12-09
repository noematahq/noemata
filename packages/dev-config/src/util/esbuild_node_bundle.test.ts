import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Metafile } from 'esbuild';
import {
  assertBundleIsLoadable,
  assertPublishableLayout,
  inlinedDirnameDependents,
  inlinedNativeAddons,
  isNativeAddonPackage,
} from './esbuild_node_bundle.ts';
import { isUnbundlable, UNBUNDLABLE_PACKAGES } from './bundle_externals.ts';

/** A metafile's `inputs` half — the source files a build inlined. */
function withInputs(inputs: string[]): Pick<Metafile, 'inputs'> {
  return { inputs: Object.fromEntries(inputs.map((path) => [path, { bytes: 0, imports: [] }])) };
}

/** Writes output files and returns their metafile entries. Multiple files model split builds. */
function writeOutputs(root: string, files: Record<string, string>): Pick<Metafile, 'outputs'> {
  for (const [relativePath, source] of Object.entries(files)) {
    const absolute = join(root, relativePath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, source);
  }
  return {
    outputs: Object.fromEntries(
      Object.keys(files).map((path) => [path, { bytes: 0, inputs: {}, imports: [], exports: [] }]),
    ),
  };
}

describe('isNativeAddonPackage', () => {
  it('detects the prebuild pattern (platform-gated optional deps)', () => {
    expect(
      isNativeAddonPackage({
        optionalDependencies: {
          '@parcel/watcher-darwin-arm64': '2.5.6',
          '@parcel/watcher-linux-x64-glibc': '2.5.6',
          '@parcel/watcher-win32-ia32': '2.5.6',
        },
      }),
    ).toBe(true);
  });

  it('detects a node-gyp build (gypfile)', () => {
    expect(isNativeAddonPackage({ gypfile: true })).toBe(true);
  });

  it('does not flag pure-JS packages', () => {
    expect(isNativeAddonPackage({})).toBe(false);
    expect(isNativeAddonPackage({ optionalDependencies: { fsevents: '^2' } })).toBe(false);
    expect(isNativeAddonPackage({ gypfile: false })).toBe(false);
  });
});

describe('inlinedNativeAddons', () => {
  const root = mkdtempSync(join(tmpdir(), 'esbuild-node-bundle-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  function writePackage(relativeDir: string, manifest: Record<string, unknown>): string {
    const dir = join(root, relativeDir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest));
    return dir;
  }

  function metafileWith(inputs: string[]): Pick<Metafile, 'inputs'> {
    return {
      inputs: Object.fromEntries(inputs.map((path) => [path, { bytes: 0, imports: [] }])),
    };
  }

  it('returns only inlined third-party packages that are native addons', () => {
    writePackage('node_modules/@parcel/watcher', {
      optionalDependencies: { '@parcel/watcher-darwin-arm64': '2.5.6' },
    });
    writePackage('node_modules/picomatch', {});
    writePackage('node_modules/@noemata/watcher', {
      optionalDependencies: { '@parcel/watcher-darwin-arm64': '2.5.6' },
    });

    const metafile = metafileWith([
      'src/server/start.ts', // first-party source — no node_modules segment
      'node_modules/@parcel/watcher/index.js',
      'node_modules/@parcel/watcher/wrapper.js', // same package, deduped
      'node_modules/picomatch/lib/picomatch.js',
      'node_modules/@noemata/watcher/src/watcher.ts', // first-party scope — ignored
    ]);

    expect(inlinedNativeAddons(metafile, { cwd: root })).toEqual(['@parcel/watcher']);
  });

  it('resolves nested pnpm store paths to the real package dir', () => {
    writePackage('node_modules/.pnpm/@parcel+watcher@2.5.6/node_modules/@parcel/watcher', {
      optionalDependencies: { '@parcel/watcher-linux-x64-glibc': '2.5.6' },
    });

    const metafile = metafileWith([
      'node_modules/.pnpm/@parcel+watcher@2.5.6/node_modules/@parcel/watcher/index.js',
    ]);

    expect(inlinedNativeAddons(metafile, { cwd: root })).toEqual(['@parcel/watcher']);
  });

  it('is empty when nothing native is inlined', () => {
    const metafile = metafileWith(['node_modules/picomatch/lib/picomatch.js']);
    expect(inlinedNativeAddons(metafile, { cwd: root })).toEqual([]);
  });
});

describe('isUnbundlable', () => {
  it('is true for a package that cannot survive bundling', () => {
    expect(isUnbundlable('@parcel/watcher')).toBe(true);
    expect(isUnbundlable('pino')).toBe(true);
  });

  it('is true for a package whose license does not permit redistribution', () => {
    expect(isUnbundlable('@anthropic-ai/claude-agent-sdk')).toBe(true);
  });

  it('is false for everything else', () => {
    expect(isUnbundlable('rxjs')).toBe(false);
  });

  it('documents a reason for every package it keeps external', () => {
    for (const reason of Object.values(UNBUNDLABLE_PACKAGES)) {
      expect(reason.length).toBeGreaterThan(0);
    }
  });

  // Package names can match Object.prototype properties.
  it('does not treat Object.prototype members as unbundlable', () => {
    for (const name of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
      expect(isUnbundlable(name)).toBe(false);
    }
  });
});

describe('assertBundleIsLoadable', () => {
  const root = mkdtempSync(join(tmpdir(), 'esbuild-loadable-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('accepts a bundle with no unbundlable packages inlined', () => {
    const metafile = {
      ...withInputs([]),
      ...writeOutputs(root, { 'out/bundle.mjs': 'export const ok = 1;\n' }),
    };
    expect(() => assertBundleIsLoadable(metafile, { cwd: root, app: 'server' })).not.toThrow();
  });

  it('names the offending package and the fix', () => {
    const dir = join(root, 'node_modules/pino');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.js'), 'const p = __dirname;\n');
    const metafile = {
      ...withInputs(['node_modules/pino/index.js']),
      ...writeOutputs(root, { 'out/bundle.mjs': 'const p = __dirname;\n' }),
    };

    expect(() => assertBundleIsLoadable(metafile, { cwd: root, app: 'server' })).toThrow(
      /The server bundle inlined 1 package.*\bpino\b.*UNBUNDLABLE_PACKAGES/s,
    );
  });
});

describe('assertPublishableLayout', () => {
  const root = mkdtempSync(join(tmpdir(), 'esbuild-layout-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const layout = (outfile: string) => ({ cwd: root, outfile, app: 'CLI' });

  it('accepts the entry, its chunks directory, and non-script siblings', () => {
    const metafile = writeOutputs(root, {
      'ok/main.js': 'export const ok = 1;',
      'ok/chunks/command-ABCD1234.js': 'export const lazy = 2;',
      'ok/main.js.map': '{}',
      'ok/README.md': '',
    });

    expect(() => assertPublishableLayout(metafile, layout('ok/main.js'))).not.toThrow();
  });

  // Split chunks belong in the configured chunks directory.
  it('rejects a script emitted outside the chunks directory', () => {
    const metafile = writeOutputs(root, {
      'flat/main.js': 'export const ok = 1;',
      'flat/command-ABCD1234.js': 'export const lazy = 2;',
    });

    expect(() => assertPublishableLayout(metafile, layout('flat/main.js'))).toThrow(
      /emitted 1 script\(s\) outside its entry and `chunks\/`.*command-ABCD1234\.js.*widen `files`/s,
    );
  });

  it('does not mistake a sibling directory for the chunks directory', () => {
    const metafile = writeOutputs(root, {
      'near/main.js': 'export const ok = 1;',
      'near/chunks-extra/command-ABCD1234.js': 'export const lazy = 2;',
    });

    expect(() => assertPublishableLayout(metafile, layout('near/main.js'))).toThrow(/chunks-extra/);
  });
});

describe('inlinedDirnameDependents', () => {
  const root = mkdtempSync(join(tmpdir(), 'esbuild-dirname-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  function writeSource(relativePath: string, source: string): void {
    const absolute = join(root, relativePath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, source);
  }

  const DIRNAME_USE = 'const worker = join(__dirname, "lib", "worker.js");';

  it('names the inlined packages that reference __dirname', () => {
    writeSource('node_modules/thread-stream/index.js', DIRNAME_USE);
    writeSource('node_modules/picomatch/lib/picomatch.js', 'module.exports = () => {};');

    const metafile = {
      ...withInputs([
        'node_modules/thread-stream/index.js',
        'node_modules/picomatch/lib/picomatch.js',
      ]),
      ...writeOutputs(root, { 'out/start.mjs': DIRNAME_USE }),
    };

    expect(inlinedDirnameDependents(metafile, { cwd: root })).toEqual(['thread-stream']);
  });

  // A split chunk can contain the reference even when the entry does not.
  it('scans every emitted chunk, not just the entry', () => {
    writeSource('node_modules/thread-stream/index.js', DIRNAME_USE);

    const metafile = {
      ...withInputs(['node_modules/thread-stream/index.js']),
      ...writeOutputs(root, {
        'split/start.mjs': 'export const noop = () => {};',
        'split/chunk-ABCD1234.mjs': DIRNAME_USE,
      }),
    };

    expect(inlinedDirnameDependents(metafile, { cwd: root })).toEqual(['thread-stream']);
  });

  it('is empty when the emitted output has no such reference', () => {
    // Source can mention `__dirname` in code that esbuild removes from output.
    writeSource('node_modules/thread-stream/index.js', DIRNAME_USE);

    const metafile = {
      ...withInputs(['node_modules/thread-stream/index.js']),
      ...writeOutputs(root, { 'clean/start.mjs': 'export const noop = () => {};' }),
    };

    expect(inlinedDirnameDependents(metafile, { cwd: root })).toEqual([]);
  });

  it('ignores property accesses and longer identifiers', () => {
    writeSource(
      'node_modules/innocent/index.js',
      'export const a = opts.__dirname; export const b = my__dirnameHelper;',
    );

    const metafile = {
      ...withInputs(['node_modules/innocent/index.js']),
      ...writeOutputs(root, {
        'props/start.mjs': 'const a = opts.__dirname; const b = __dirname;',
      }),
    };

    expect(inlinedDirnameDependents(metafile, { cwd: root })).toEqual([]);
  });

  // Sourcemaps and binary assets are not executable JavaScript.
  it('reads only the emitted JS', () => {
    writeSource('node_modules/thread-stream/index.js', DIRNAME_USE);

    const metafile = {
      ...withInputs(['node_modules/thread-stream/index.js']),
      ...writeOutputs(root, {
        'assets/start.mjs': 'export const noop = () => {};',
        'assets/start.mjs.map': JSON.stringify({ sourcesContent: [DIRNAME_USE] }),
        'assets/logo-ABCD1234.png': DIRNAME_USE,
      }),
    };

    expect(inlinedDirnameDependents(metafile, { cwd: root })).toEqual([]);
  });
});
