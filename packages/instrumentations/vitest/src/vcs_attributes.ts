import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Attributes } from '@opentelemetry/api';
import {
  ATTR_VCS_OWNER_NAME,
  ATTR_VCS_PROVIDER_NAME,
  ATTR_VCS_REF_HEAD_NAME,
  ATTR_VCS_REF_HEAD_REVISION,
  ATTR_VCS_REF_HEAD_TYPE,
  ATTR_VCS_REPOSITORY_NAME,
  ATTR_VCS_REPOSITORY_URL_FULL,
  VCS_REF_HEAD_TYPE_VALUE_BRANCH,
} from './semconv.ts';
import { ATTR_VITEST_VCS_DEFAULT_BRANCH } from './vitest_attributes.ts';

const GIT_TIMEOUT_MS = 2_000;

const PROVIDERS_BY_HOST: Record<string, string> = {
  'github.com': 'github',
  'gitlab.com': 'gitlab',
  'bitbucket.org': 'bitbucket',
};

/** The `vcs.*` repository attributes of a Git remote URL. */
export interface RepositoryAttributes {
  url: string;
  name: string;
  owner: string | null;
  provider: string | null;
}

/**
 * Parses an HTTP(S), SSH or scp-style Git remote into a repository URL without
 * credentials or a `.git` suffix. An HTTP(S) remote keeps its scheme and a
 * non-default port; an SSH or scp-style remote becomes an HTTPS URL on its host,
 * because its port is the SSH port. Returns `null` for local paths and `file:`
 * remotes, which have no repository URL.
 */
export function parseRepositoryUrl(remote: string): RepositoryAttributes | null {
  const location = remoteLocation(remote.trim());
  if (location === null) {
    return null;
  }
  const segments = location.path
    .replace(/\.git$/, '')
    .split('/')
    .filter((segment) => segment.length > 0);
  const name = segments.at(-1);
  if (name === undefined) {
    return null;
  }
  const owner = segments.slice(0, -1).join('/');
  return {
    url: `${location.origin}/${segments.join('/')}`,
    name,
    owner: owner.length > 0 ? owner : null,
    provider: PROVIDERS_BY_HOST[location.host] ?? null,
  };
}

/** The host of a remote, the origin of its repository URL, and its path. */
interface RemoteLocation {
  host: string;
  origin: string;
  path: string;
}

function remoteLocation(remote: string): RemoteLocation | null {
  // A one-letter host is a Windows drive letter, which Git treats as a local path.
  const scp = /^(?:[^@/]+@)?([^:/\\]{2,}):(?!\/)(.+)$/.exec(remote);
  if (scp !== null && !remote.includes('://')) {
    const host = scp[1]!.toLowerCase();
    return { host, origin: `https://${host}`, path: scp[2]! };
  }
  let url: URL;
  try {
    url = new URL(remote);
  } catch {
    return null;
  }
  if (!['http:', 'https:', 'ssh:', 'git:', 'git+ssh:'].includes(url.protocol) || !url.hostname) {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const origin =
    url.protocol === 'http:' || url.protocol === 'https:'
      ? `${url.protocol}//${url.host.toLowerCase()}`
      : `https://${host}`;
  return { host, origin, path: url.pathname };
}

/**
 * Reads the head revision, the branch, the `origin` remote and its default
 * branch of the Git checkout at `cwd`. Omits each attribute whose Git command
 * fails, for example the branch of a detached HEAD.
 */
export async function readVcsAttributes(cwd: string): Promise<Attributes> {
  const [revision, branch, remote, remoteHead] = await Promise.all([
    git(cwd, ['rev-parse', 'HEAD']),
    git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
    git(cwd, ['config', '--get', 'remote.origin.url']),
    git(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']),
  ]);
  const attributes: Attributes = {};
  if (revision !== null) {
    attributes[ATTR_VCS_REF_HEAD_REVISION] = revision;
  }
  if (branch !== null) {
    attributes[ATTR_VCS_REF_HEAD_NAME] = branch;
    attributes[ATTR_VCS_REF_HEAD_TYPE] = VCS_REF_HEAD_TYPE_VALUE_BRANCH;
  }
  // `git clone` sets `origin/HEAD` to the remote's default branch, such as `origin/main`.
  if (remoteHead !== null && remoteHead.startsWith('origin/')) {
    attributes[ATTR_VITEST_VCS_DEFAULT_BRANCH] = remoteHead.slice('origin/'.length);
  }
  const repository = remote === null ? null : parseRepositoryUrl(remote);
  if (repository !== null) {
    attributes[ATTR_VCS_REPOSITORY_URL_FULL] = repository.url;
    attributes[ATTR_VCS_REPOSITORY_NAME] = repository.name;
    if (repository.owner !== null) {
      attributes[ATTR_VCS_OWNER_NAME] = repository.owner;
    }
    if (repository.provider !== null) {
      attributes[ATTR_VCS_PROVIDER_NAME] = repository.provider;
    }
  }
  return attributes;
}

/** Returns the trimmed stdout of a Git command, or `null` when it fails or prints nothing. */
async function git(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await promisify(execFile)('git', args, { cwd, timeout: GIT_TIMEOUT_MS });
    const output = stdout.trim();
    return output.length > 0 ? output : null;
  } catch {
    return null;
  }
}
