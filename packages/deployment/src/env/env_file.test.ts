import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnrepresentableEnvValueError } from './env_file_errors.ts';
import { ensureEnvFilePermissions, readEnvFile, updateEnvFile } from './env_file.ts';

let dir: string;
let envFile: string;

beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-env-'));
  envFile = path.join(dir, '.env');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fsp.rm(dir, { recursive: true, force: true });
});

async function mode(file: string): Promise<string> {
  return ((await fsp.stat(file)).mode & 0o777).toString(8);
}

describe('updateEnvFile', () => {
  it('creates the file with owner-only permissions', async () => {
    await updateEnvFile(envFile, { NOEMATA_ENCRYPTION_SERVER_KEY: 'a'.repeat(64) });

    expect(await mode(envFile)).toBe('600');
    expect(await readEnvFile(envFile)).toEqual({ NOEMATA_ENCRYPTION_SERVER_KEY: 'a'.repeat(64) });
  });

  it('tightens the permissions of a file that already existed', async () => {
    await fsp.writeFile(envFile, 'EXISTING=1\n', { mode: 0o644 });
    expect(await mode(envFile)).toBe('644');

    await updateEnvFile(envFile, { ADDED: '2' });

    expect(await mode(envFile)).toBe('600');
  });

  it('applies concurrent updates one after another and leaves no lock or temporary file', async () => {
    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        updateEnvFile(envFile, { [`KEY_${index}`]: `${index}` }),
      ),
    );
    expect({
      values: await readEnvFile(envFile),
      files: (await fsp.readdir(dir)).sort(),
    }).toEqual({
      values: Object.fromEntries(
        Array.from({ length: 8 }, (_, index) => [`KEY_${index}`, `${index}`]),
      ),
      files: ['.env'],
    });
  });

  it('keeps both updates when two writers find the same stale lock', async () => {
    const lock = `${envFile}.lock`;
    await fsp.writeFile(lock, 'stopped-writer');
    const stale = new Date(Date.now() - 60_000);
    await fsp.utimes(lock, stale, stale);
    // Both writers find the stale lock. The second acts on that only while the
    // first is writing under its own lock, and the first waits briefly for it.
    const stat = fsp.stat.bind(fsp);
    const rename = fsp.rename.bind(fsp);
    let arrivals = 0;
    let firstWriting = () => {};
    const writing = new Promise<void>((resolve) => {
      firstWriting = resolve;
    });
    let secondWrote = () => {};
    const wrote = new Promise<void>((resolve) => {
      secondWrote = resolve;
    });
    let bothArrived = () => {};
    const arrived = new Promise<void>((resolve) => {
      bothArrived = resolve;
    });
    vi.spyOn(fsp, 'stat').mockImplementation(async (target, ...rest) => {
      const result = await stat(target, ...rest);
      if (String(target) !== lock || arrivals >= 2) {
        return result;
      }
      arrivals += 1;
      if (arrivals === 1) {
        await arrived;
      } else {
        bothArrived();
        await writing;
      }
      return result;
    });
    let renames = 0;
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      renames += 1;
      if (String(to) === envFile && renames === 1) {
        firstWriting();
        await Promise.race([wrote, new Promise((resolve) => setTimeout(resolve, 200))]);
      } else if (String(to) === envFile) {
        secondWrote();
      }
      return rename(from, to);
    });
    await Promise.all([
      updateEnvFile(envFile, { FIRST: '1' }),
      updateEnvFile(envFile, { SECOND: '2' }),
    ]);
    expect({
      values: await readEnvFile(envFile),
      files: (await fsp.readdir(dir)).sort(),
    }).toEqual({ values: { FIRST: '1', SECOND: '2' }, files: ['.env'] });
  });

  it('tightens the permissions of a file whose contents do not change', async () => {
    await fsp.writeFile(envFile, 'EXISTING=1\n', { mode: 0o644 });
    await fsp.chmod(envFile, 0o644);

    await updateEnvFile(envFile, { EXISTING: '1' });

    expect(await mode(envFile)).toBe('600');
  });

  it('takes over a lock that a stopped writer left behind', async () => {
    const lock = `${envFile}.lock`;
    await fsp.writeFile(lock, '');
    const stale = new Date(Date.now() - 60_000);
    await fsp.utimes(lock, stale, stale);
    await updateEnvFile(envFile, { KEY: 'value' });
    expect(await readEnvFile(envFile)).toEqual({ KEY: 'value' });
  });

  it('preserves comments, blank lines and untouched entries', async () => {
    await fsp.writeFile(
      envFile,
      ['# my project secrets', 'NOEMATA_USERNAME=default', '', '# trailing note', ''].join('\n'),
    );

    await updateEnvFile(envFile, { NOEMATA_ENCRYPTION_SERVER_KEY: 'deadbeef' });

    expect(await fsp.readFile(envFile, 'utf-8')).toBe(
      [
        '# my project secrets',
        'NOEMATA_USERNAME=default',
        '',
        '# trailing note',
        'NOEMATA_ENCRYPTION_SERVER_KEY=deadbeef',
        '',
      ].join('\n'),
    );
  });

  it('leaves an untouched entry byte-for-byte, however it was spelled', async () => {
    const original = ['export QUOTED="a # b"', "SINGLE='c # d'", 'PLAIN=e'].join('\n');
    await fsp.writeFile(envFile, `${original}\n`);

    await updateEnvFile(envFile, { ADDED: 'x' });

    expect(await fsp.readFile(envFile, 'utf-8')).toBe(`${original}\nADDED=x\n`);
  });

  it('replaces a key in place rather than appending a second assignment', async () => {
    await fsp.writeFile(envFile, ['A=1', 'B=2', 'C=3'].join('\n'));

    await updateEnvFile(envFile, { B: 'two' });

    expect(await fsp.readFile(envFile, 'utf-8')).toBe('A=1\nB=two\nC=3\n');
  });

  it('collapses a key assigned more than once to a single line', async () => {
    await fsp.writeFile(envFile, ['A=1', 'B=first', 'C=3', 'B=second'].join('\n'));

    await updateEnvFile(envFile, { B: 'final' });

    expect(await fsp.readFile(envFile, 'utf-8')).toBe('A=1\nB=final\nC=3\n');
  });

  it('removes a key set to undefined', async () => {
    await fsp.writeFile(envFile, ['A=1', '# keep me', 'B=2'].join('\n'));

    await updateEnvFile(envFile, { B: undefined });

    expect(await fsp.readFile(envFile, 'utf-8')).toBe('A=1\n# keep me\n');
  });

  it('does not accumulate blank lines across repeated updates', async () => {
    await updateEnvFile(envFile, { A: '1' });
    await updateEnvFile(envFile, { B: '2' });
    await updateEnvFile(envFile, { C: '3' });

    expect(await fsp.readFile(envFile, 'utf-8')).toBe('A=1\nB=2\nC=3\n');
  });

  /**
   * dotenv's quoted alternatives only match a *closed* pair, so an unclosed
   * quote is read as an ordinary single-line value and every later line is
   * still its own entry. Absorbing to end-of-file instead would delete them
   * all — the encryption key included, which the next `init` or `config` regenerates.
   */
  it('does not swallow the rest of the file after an unterminated quote', async () => {
    await fsp.writeFile(
      envFile,
      'A=1\nB="oops\nNOEMATA_ENCRYPTION_SERVER_KEY=abc\nMY_OWN_KEY=keepme\n',
    );

    await updateEnvFile(envFile, { B: 'newpass' });

    expect(await readEnvFile(envFile)).toEqual({
      A: '1',
      B: 'newpass',
      NOEMATA_ENCRYPTION_SERVER_KEY: 'abc',
      MY_OWN_KEY: 'keepme',
    });
  });

  /** `source .env` silently stops exporting a key whose `export` we drop. */
  it('keeps the `export` prefix of a key it replaces', async () => {
    await fsp.writeFile(envFile, 'export NOEMATA_PASSWORD=old\nOTHER=1\n');

    await updateEnvFile(envFile, { NOEMATA_PASSWORD: 'new' });

    expect(await fsp.readFile(envFile, 'utf-8')).toBe('export NOEMATA_PASSWORD=new\nOTHER=1\n');
  });

  it('keeps the `KEY: value` spelling, quoting against that syntax', async () => {
    await fsp.writeFile(envFile, 'KEY: old\n');

    await updateEnvFile(envFile, { KEY: 'new #hash' });

    expect(await readEnvFile(envFile)).toEqual({ KEY: 'new #hash' });
    expect(await fsp.readFile(envFile, 'utf-8')).toContain('KEY: ');
  });

  it('keeps a multi-line quoted value intact', async () => {
    const original = ['CERT="-----BEGIN-----', 'abc', '-----END-----"', 'AFTER=1'].join('\n');
    await fsp.writeFile(envFile, `${original}\n`);

    await updateEnvFile(envFile, { AFTER: '2' });

    expect(await fsp.readFile(envFile, 'utf-8')).toBe(
      ['CERT="-----BEGIN-----', 'abc', '-----END-----"', 'AFTER=2', ''].join('\n'),
    );
  });
});

describe('value round-tripping', () => {
  // What the module exists for: a value must read back exactly as it was set,
  // however it is spelled. An unquoted `#` truncates at the hash on the way in.
  const values: Record<string, string> = {
    plain: 'abc123',
    hex: 'deadbeef'.repeat(8),
    hash: 'p@ss#word',
    'hash and spaces': 'p@ss#word with spaces',
    'leading space': '  indented',
    'trailing space': 'trailed  ',
    backslash: String.raw`back\slash`,
    'literal backslash-n': String.raw`not\na newline`,
    'double quote': 'he said "hi"',
    'single quote': "it's fine",
    'dollar brace': 'a${B}c',
    equals: 'a=b=c',
    empty: '',
    newline: 'line1\nline2',
    'single quote and newline': "it's\nmultiline",
    // Spelled by verifying candidates against dotenv rather than by predicting
    // its rules: a transcription of them refused this, which the parser accepts.
    'both quote characters': `mixed'"quotes`,
    'both quotes and a newline': `a'b"c\nd`,
  };

  for (const [name, value] of Object.entries(values)) {
    it(`round-trips ${name}`, async () => {
      await updateEnvFile(envFile, { NOEMATA_PASSWORD: value });

      expect(await readEnvFile(envFile)).toEqual({ NOEMATA_PASSWORD: value });
    });
  }

  it('survives a second update that rewrites a different key', async () => {
    await updateEnvFile(envFile, { NOEMATA_PASSWORD: 'p@ss#word with spaces' });
    await updateEnvFile(envFile, { NOEMATA_ENCRYPTION_SERVER_KEY: 'beef'.repeat(16) });

    expect(await readEnvFile(envFile)).toEqual({
      NOEMATA_PASSWORD: 'p@ss#word with spaces',
      NOEMATA_ENCRYPTION_SERVER_KEY: 'beef'.repeat(16),
    });
  });

  // Both quote characters *and* a `#`: every quoting leaves either the `#`
  // starting a comment or a quote closing early, so there is nothing to write.
  it('refuses a value with no spelling rather than mangling it', async () => {
    await expect(updateEnvFile(envFile, { NOEMATA_PASSWORD: `a'b"c#d` })).rejects.toThrow(
      UnrepresentableEnvValueError,
    );
  });
});

describe('ensureEnvFilePermissions', () => {
  it('tightens an existing file', async () => {
    await fsp.writeFile(envFile, 'A=1\n', { mode: 0o644 });

    await ensureEnvFilePermissions(envFile);

    expect(await mode(envFile)).toBe('600');
  });

  it('is a no-op when there is no .env', async () => {
    await expect(ensureEnvFilePermissions(envFile)).resolves.toBeUndefined();
  });
});
