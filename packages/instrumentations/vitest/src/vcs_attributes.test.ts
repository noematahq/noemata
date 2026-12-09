import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { git } from '@noemata/dev-config/testing/git.ts';
import { parseRepositoryUrl, readVcsAttributes } from './vcs_attributes.ts';

describe('parseRepositoryUrl', () => {
  it('parses scp-style, SSH and HTTPS remotes into HTTPS URLs without credentials', () => {
    const remotes = [
      'git@github.com:acme/widgets.git',
      'ssh://git@github.com/acme/widgets.git',
      'https://user:token@github.com/acme/widgets.git',
      'https://github.com/acme/widgets/',
      'git+ssh://git@gitlab.com/group/subgroup/widgets.git',
      'https://git.example.com/widgets',
    ];
    expect(
      Object.fromEntries(remotes.map((remote) => [remote, parseRepositoryUrl(remote)])),
    ).toEqual({
      'git@github.com:acme/widgets.git': {
        url: 'https://github.com/acme/widgets',
        name: 'widgets',
        owner: 'acme',
        provider: 'github',
      },
      'ssh://git@github.com/acme/widgets.git': {
        url: 'https://github.com/acme/widgets',
        name: 'widgets',
        owner: 'acme',
        provider: 'github',
      },
      'https://user:token@github.com/acme/widgets.git': {
        url: 'https://github.com/acme/widgets',
        name: 'widgets',
        owner: 'acme',
        provider: 'github',
      },
      'https://github.com/acme/widgets/': {
        url: 'https://github.com/acme/widgets',
        name: 'widgets',
        owner: 'acme',
        provider: 'github',
      },
      'git+ssh://git@gitlab.com/group/subgroup/widgets.git': {
        url: 'https://gitlab.com/group/subgroup/widgets',
        name: 'widgets',
        owner: 'group/subgroup',
        provider: 'gitlab',
      },
      'https://git.example.com/widgets': {
        url: 'https://git.example.com/widgets',
        name: 'widgets',
        owner: null,
        provider: null,
      },
    });
  });

  it('keeps the scheme and a non-default port of HTTP(S) remotes and drops SSH ports', () => {
    const remotes = [
      'https://user:token@git.example.com:8443/team/widgets.git',
      'https://git.example.com:443/team/widgets.git',
      'http://git.example.com:8080/team/widgets',
      'ssh://git@git.example.com:2222/team/widgets.git',
    ];
    expect(
      Object.fromEntries(remotes.map((remote) => [remote, parseRepositoryUrl(remote)?.url])),
    ).toEqual({
      'https://user:token@git.example.com:8443/team/widgets.git':
        'https://git.example.com:8443/team/widgets',
      'https://git.example.com:443/team/widgets.git': 'https://git.example.com/team/widgets',
      'http://git.example.com:8080/team/widgets': 'http://git.example.com:8080/team/widgets',
      'ssh://git@git.example.com:2222/team/widgets.git': 'https://git.example.com/team/widgets',
    });
  });

  it('returns null for local remotes', () => {
    expect(
      [
        '/srv/git/widgets.git',
        '../widgets',
        'file:///srv/git/widgets.git',
        'C:\\repos\\widgets',
      ].map(parseRepositoryUrl),
    ).toEqual([null, null, null, null]);
  });
});

describe('readVcsAttributes', () => {
  it("reads the branch, the remote and the remote's default branch", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'vcs-attributes-'));
    try {
      const origin = path.join(root, 'origin');
      const checkout = path.join(root, 'checkout');
      git(root, 'init', '--quiet', '--initial-branch=trunk', origin);
      git(origin, 'commit', '--quiet', '--allow-empty', '--message=initial');
      git(root, 'clone', '--quiet', origin, checkout);
      git(checkout, 'switch', '--quiet', '--create', 'feature');
      git(checkout, 'remote', 'set-url', 'origin', 'git@github.com:acme/widgets.git');
      const attributes = await readVcsAttributes(checkout);
      expect({
        ...attributes,
        'vcs.ref.head.revision': typeof attributes['vcs.ref.head.revision'],
      }).toEqual({
        'vcs.ref.head.revision': 'string',
        'vcs.ref.head.name': 'feature',
        'vcs.ref.head.type': 'branch',
        'vcs.repository.url.full': 'https://github.com/acme/widgets',
        'vcs.repository.name': 'widgets',
        'vcs.owner.name': 'acme',
        'vcs.provider.name': 'github',
        'vitest.vcs.default_branch': 'trunk',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
