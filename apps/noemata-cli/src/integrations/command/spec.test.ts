import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { packageNameOf, parseIntegrationSpec } from './spec.ts';

describe('packageNameOf', () => {
  it.each([
    ['@acme/noemata-docker', '@acme/noemata-docker'],
    ['@acme/noemata-docker@1.2.0', '@acme/noemata-docker'],
    ['noemata-docker@latest', 'noemata-docker'],
    ['noemata-docker', 'noemata-docker'],
  ])('%s → %s', (spec, name) => {
    expect(packageNameOf(spec)).toBe(name);
  });
});

describe('parseIntegrationSpec', () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-spec-'));
    await fsp.mkdir(path.join(cwd, 'checkout'));
  });

  afterEach(async () => {
    await fsp.rm(cwd, { recursive: true, force: true });
  });

  const options = () => ({ cwd, knownIds: ['codex', 'docker'] });

  it('recognises a shipped id', async () => {
    expect(await parseIntegrationSpec('codex', options())).toEqual({
      integration: { id: 'codex' },
    });
  });

  it('expands ~ to the home directory', async () => {
    expect(await parseIntegrationSpec('~/noemata-demo', options())).toEqual({
      path: { dir: path.join(os.homedir(), 'noemata-demo') },
    });
  });

  it('treats a relative or absolute path as a local checkout', async () => {
    expect(await parseIntegrationSpec('./checkout', options())).toEqual({
      path: { dir: path.join(cwd, 'checkout') },
    });
    expect(await parseIntegrationSpec(path.join(cwd, 'checkout'), options())).toEqual({
      path: { dir: path.join(cwd, 'checkout') },
    });
  });

  it('treats a bare name that is an existing directory as a path', async () => {
    expect(await parseIntegrationSpec('checkout', options())).toEqual({
      path: { dir: path.join(cwd, 'checkout') },
    });
  });

  it('treats everything else as an npm spec, keeping the version', async () => {
    expect(await parseIntegrationSpec('@acme/noemata-docker@1.2.0', options())).toEqual({
      package: { name: '@acme/noemata-docker', spec: '@acme/noemata-docker@1.2.0' },
    });
  });
});
