import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

const directory = 'test-output/server-memory';
const artifact = 'apps/noemata-cli/.build/dist';
const execute = (command: string, ...args: string[]) =>
  execFileSync(command, args, { encoding: 'utf8' }).trim();
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const files = (
  await readdir(join(artifact, 'vendor/app/.build'), { recursive: true, withFileTypes: true })
)
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name))
  .sort();
const manifest = Object.fromEntries(
  await Promise.all(
    files.map(async (path) => [relative(artifact, path), digest(await readFile(path))] as const),
  ),
);
const sourceCommit = execute('git', 'rev-parse', 'HEAD');
const runtimeLock = execFileSync('docker', [
  'exec',
  'noemata-memory-server',
  'cat',
  '/app/pnpm-lock.yaml',
]);
const environment = {
  source_commit: sourceCommit,
  production_source_commit: execute('git', 'rev-parse', process.argv[2] ?? sourceCommit),
  runtime_image: JSON.parse(execute('docker', 'image', 'inspect', 'noemata-memory-runtime:d740'))[0]
    .Id,
  node_versions: JSON.parse(
    execute(
      'docker',
      'exec',
      'noemata-memory-server',
      'node',
      '-e',
      'console.log(JSON.stringify(process.versions))',
    ),
  ),
  kernel: execute('docker', 'exec', 'noemata-memory-server', 'uname', '-a'),
  chromium: execute('docker', 'exec', 'noemata-memory-browser', 'chromium', '--version'),
  playwright: execute(
    'docker',
    'exec',
    '-w',
    '/browser',
    'noemata-memory-browser',
    'node',
    '-p',
    'require("playwright/package.json").version',
  ),
  external_dependencies: JSON.parse(
    execute(
      'docker',
      'exec',
      '-w',
      '/app',
      'noemata-memory-server',
      'node',
      '-e',
      'const fs=require("fs");const p=require("./package.json");console.log(JSON.stringify(Object.fromEntries(Object.keys(p.dependencies).map(n=>[n,JSON.parse(fs.readFileSync("node_modules/"+n+"/package.json")).version]))))',
    ),
  ),
  runtime_lock_sha256: digest(runtimeLock),
  packs_sha256: digest(await readFile(join(directory, 'packs.json'))),
  seed: JSON.parse(await readFile(join(directory, 'seed.json'), 'utf8')),
  bundled_artifact_sha256: digest(JSON.stringify(manifest)),
  bundled_file_count: files.length,
  limits: {
    server_bytes: 8 * 2 ** 30,
    browser_bytes: 4 * 2 ** 30,
    clickhouse_bytes: 2 * 2 ** 30,
    server_cpus: '0-7',
    swap: false,
  },
  probe_interval_ms: 500,
  sampling_interval_bytes: 65536,
  measurement_output: '/measurement (outside watched workspace)',
};
await Promise.all([
  writeFile(join(directory, 'runtime-pnpm-lock.yaml'), runtimeLock),
  writeFile(join(directory, 'environment.json'), JSON.stringify(environment, null, 2) + '\n'),
  writeFile(join(directory, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n'),
]);
