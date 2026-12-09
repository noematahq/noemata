import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * npm installs the CLI as `node_modules/.bin/noemata -> ../noemata/main.js`, and
 * `process.argv[1]` is the path *as invoked* — the symlink. Anything deriving a
 * sibling path from the entry (the vendored server bundle, the integration
 * assets) then looks inside `.bin/` and finds nothing, with no error: both call
 * sites fall back rather than throw. This reproduces that layout so the
 * canonicalisation can't be dropped without a red test.
 */
describe('SELF_ENTRY', () => {
  const root = mkdtempSync(join(tmpdir(), 'noemata-self-entry-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('resolves through the bin symlink to the real entry', () => {
    const pkg = join(root, 'node_modules/noemata');
    const bin = join(root, 'node_modules/.bin');
    mkdirSync(pkg, { recursive: true });
    mkdirSync(bin, { recursive: true });
    // Print what a sibling-path lookup would use, from a module whose own
    // location differs from the entry's — exactly the split-bundle shape.
    writeFileSync(
      join(pkg, 'main.js'),
      "import { realpathSync } from 'node:fs';\n" +
        "import path from 'node:path';\n" +
        'process.stdout.write(path.dirname(realpathSync(path.resolve(process.argv[1]))));\n',
    );
    symlinkSync('../noemata/main.js', join(bin, 'noemata'));

    const resolved = execFileSync('node', [join(bin, 'noemata')], { encoding: 'utf8' });

    expect(resolved).toBe(realpathSync(pkg));
  });
});
