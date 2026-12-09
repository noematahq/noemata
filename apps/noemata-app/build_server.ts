import { rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertBundleIsLoadable,
  assertPublishableLayout,
  buildNodeBundle,
} from '@noemata/dev-config/util/esbuild_node_bundle.ts';
import {
  SERVER_BUILD_BUNDLE,
  SERVER_BUILD_DIR,
  SERVER_BUILD_META,
} from './src/server/build_paths.ts';

const rootDir = import.meta.dirname;
const outfile = resolve(rootDir, SERVER_BUILD_BUNDLE);

// Wipe the previous build first. Chunk filenames are content-hashed, so a
// rebuild leaves the old ones behind — and `vendorApp` copies the whole
// directory into the published package, which would ship every chunk this
// server has ever emitted.
rmSync(resolve(rootDir, SERVER_BUILD_DIR), { recursive: true, force: true });

/**
 * Bundle the production server entry into a self-contained ES module tree under
 * `.build/server/`. Everything it reaches is inlined except the packages that
 * provably cannot be bundled, so what has to be installed alongside it is that
 * short list rather than the app's whole dependency tree — see
 * `UNBUNDLABLE_PACKAGES`.
 *
 * The entry is production-only on purpose: development serves the UI through
 * Vite (`@fastify/vite`), and a bundle that could reach that path would inline
 * the entire build toolchain — Vite, Rolldown, LightningCSS, esbuild — into a
 * server that never runs it.
 *
 * `splitting` keeps the server's existing lazy boundaries — the per-protocol
 * OTLP exporters — off the boot path. Without
 * it esbuild inlines them, so booting parses and retains code that a given
 * deployment never runs: 6.69 MB of entry, of which V8 coverage over a real
 * dashboard render showed 21.8% of functions never execute. Everything the
 * entry emits ships together (`vendorApp` copies the whole `.build` tree), so
 * the extra files cost nothing downstream.
 */
const metafile = await buildNodeBundle({
  entryPoint: fileURLToPath(new URL('./src/server/start_production.ts', import.meta.url)),
  outfile,
  splitting: true,
});

const workerFile = resolve(rootDir, SERVER_BUILD_DIR, 'sql_worker.mjs');
const workerMetafile = await buildNodeBundle({
  entryPoint: fileURLToPath(import.meta.resolve('@noemata/frames/server/db/sql_worker.ts')),
  outfile: workerFile,
});
assertBundleIsLoadable(workerMetafile, { cwd: process.cwd(), app: 'SQL worker' });
assertPublishableLayout(workerMetafile, {
  cwd: process.cwd(),
  outfile: workerFile,
  app: 'SQL worker',
});

assertBundleIsLoadable(metafile, { cwd: process.cwd(), app: 'server' });
const telemetryWorkerFile = resolve(rootDir, SERVER_BUILD_DIR, 'telemetry_worker.mjs');
const telemetryWorkerMetafile = await buildNodeBundle({
  entryPoint: fileURLToPath(
    import.meta.resolve('@noemata/workflows/server/emit/telemetry_worker.ts'),
  ),
  outfile: telemetryWorkerFile,
});
assertBundleIsLoadable(telemetryWorkerMetafile, { cwd: process.cwd(), app: 'telemetry worker' });
assertPublishableLayout(telemetryWorkerMetafile, {
  cwd: process.cwd(),
  outfile: telemetryWorkerFile,
  app: 'telemetry worker',
});
const agentReadsFile = resolve(rootDir, SERVER_BUILD_DIR, 'agent_reads.mjs');
const agentReadsMetafile = await buildNodeBundle({
  entryPoint: fileURLToPath(import.meta.resolve('@noemata/noemata-api/api/agent/agent_reads.ts')),
  outfile: agentReadsFile,
});
assertBundleIsLoadable(agentReadsMetafile, { cwd: process.cwd(), app: 'agent reads' });
assertPublishableLayout(agentReadsMetafile, {
  cwd: process.cwd(),
  outfile: agentReadsFile,
  app: 'agent reads',
});
// `vendorApp` copies this directory wholesale, so the layout matters less here
// than for the CLI — but a script escaping `chunks/` still means the two builds
// have drifted apart, which is worth failing on.
assertPublishableLayout(metafile, { cwd: process.cwd(), outfile, app: 'server' });

// Persist the metafile so the CLI bundler (`apps/noemata-cli/build_cli.ts`) can
// read the exact set of npm packages this server bundle leaves external, and
// ship them as runtime dependencies of the published `noemata` package.
writeFileSync(
  resolve(rootDir, SERVER_BUILD_META),
  JSON.stringify({
    inputs: {
      ...metafile.inputs,
      ...workerMetafile.inputs,
      ...telemetryWorkerMetafile.inputs,
      ...agentReadsMetafile.inputs,
    },
    outputs: {
      ...metafile.outputs,
      ...workerMetafile.outputs,
      ...telemetryWorkerMetafile.outputs,
      ...agentReadsMetafile.outputs,
    },
  }),
);
