import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { downloadTarballBinary, parseChecksumFile } from './binary_install.ts';
import { ChecksumMismatchError } from './binary_install_errors.ts';

describe('parseChecksumFile', () => {
  const digest = (char: string) => char.repeat(64);
  const contents = [
    `${digest('a')}  otelcol-contrib_0.140.0_darwin_arm64.tar.gz`,
    `${digest('B')} *otelcol-contrib_0.140.0_linux_amd64.tar.gz`,
    '',
  ].join('\n');

  it('returns the lowercase digest listed for a file name', () => {
    expect({
      text: parseChecksumFile(contents, 'otelcol-contrib_0.140.0_darwin_arm64.tar.gz'),
      binary: parseChecksumFile(contents, 'otelcol-contrib_0.140.0_linux_amd64.tar.gz'),
    }).toEqual({ text: digest('a'), binary: digest('b') });
  });

  it('returns the digest of a per-file checksum that holds only the digest', () => {
    expect(parseChecksumFile(digest('C'), 'otelcol-contrib_0.162.0_darwin_arm64.tar.gz')).toBe(
      digest('c'),
    );
  });

  it('throws when the file lists no digest for the name', () => {
    expect(() => parseChecksumFile(contents, 'otelcol-contrib_0.140.0_linux_arm64.tar.gz')).toThrow(
      /no SHA-256 digest/,
    );
  });
});

describe('downloadTarballBinary', () => {
  let dir: string;
  let archive: Buffer;
  let server: Server;
  let url: string;

  beforeAll(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'binary-install-test-'));
    await fsp.mkdir(path.join(dir, 'src'));
    await fsp.writeFile(path.join(dir, 'src', 'tool'), '#!/bin/sh\necho tool\n');
    await execa('tar', [
      '-czf',
      path.join(dir, 'tool.tar.gz'),
      '-C',
      path.join(dir, 'src'),
      'tool',
    ]);
    archive = await fsp.readFile(path.join(dir, 'tool.tar.gz'));
    server = createServer((_request, response) => {
      response.end(archive);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tool.tar.gz`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it('installs the member when the archive has the expected digest', async () => {
    const destBinary = path.join(dir, 'installed-match');
    const sha256 = createHash('sha256').update(archive).digest('hex');
    await downloadTarballBinary({ url, member: 'tool', destBinary, sha256 });
    expect(await fsp.readFile(destBinary, 'utf8')).toBe('#!/bin/sh\necho tool\n');
  });

  it('installs nothing when the digest differs', async () => {
    const destBinary = path.join(dir, 'installed-mismatch');
    await expect(
      downloadTarballBinary({ url, member: 'tool', destBinary, sha256: '0'.repeat(64) }),
    ).rejects.toSatisfy(ChecksumMismatchError.is);
    await expect(fsp.access(destBinary)).rejects.toThrow();
  });
});
