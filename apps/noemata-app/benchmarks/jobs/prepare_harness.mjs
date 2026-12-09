import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** @param {string} archive @param {string} destination @param {string} revision */
export function prepareHarness(archive, destination, revision) {
  const directory = mkdtempSync(join(tmpdir(), 'benchmark-harness-'));
  try {
    execFileSync('tar', ['-xzf', archive, '-C', directory]);
    const bench = join(directory, 'bench');
    for (const name of ['register.mjs', 'run.mjs', 'build.mjs', 'delivery.mjs', 'sink.mjs']) {
      assert(readFileSync(join(bench, name), 'utf8').length > 0);
    }
    for (const name of readdirSync(bench).filter((n) => n.endsWith('.mjs'))) {
      const path = join(bench, name);
      const source = readFileSync(path, 'utf8');
      writeFileSync(
        path,
        source.replaceAll(/\/home\/bench\/[a-z][a-z0-9-]*(?=[/'"])/g, `/home/bench/${revision}`),
      );
    }
    execFileSync('tar', ['-czf', destination, '-C', directory, 'bench']);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
