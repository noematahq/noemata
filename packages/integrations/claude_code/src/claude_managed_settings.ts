import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  execCommand,
  isJSONObject,
  type Logger,
  pathExists,
  type Platform,
  safeJSONParse,
} from '@noemata/integration-sdk';

const PLIST_DOMAIN = 'com.anthropic.claudecode';

const MANAGED_FILE = 'managed-settings.json';

const DROP_IN_DIRECTORY = 'managed-settings.d';

/**
 * Managed settings paths checked for Claude Code gateway sign-in.
 */
export interface ClaudeManagedSources {
  /** Configuration profile plist paths, ordered by precedence. */
  plists: string[];
  /** System directory containing `managed-settings.json` and `managed-settings.d/`. */
  directory: string;
}

/** Returns the managed settings paths for `platform` and `username`. */
export function claudeManagedSources(platform: Platform, username: string): ClaudeManagedSources {
  switch (platform) {
    case 'darwin':
      return {
        plists: [
          ...(username === ''
            ? []
            : [`/Library/Managed Preferences/${username}/${PLIST_DOMAIN}.plist`]),
          `/Library/Managed Preferences/${PLIST_DOMAIN}.plist`,
        ],
        directory: '/Library/Application Support/ClaudeCode',
      };
    case 'linux':
      return { plists: [], directory: '/etc/claude-code' };
    case 'win32':
      return { plists: [], directory: 'C:\\Program Files\\ClaudeCode' };
  }
}

/**
 * Returns whether managed settings select Claude apps gateway sign-in
 * (`forceLoginMethod: "gateway"`). The first profile plist that parses as a
 * settings object supplies the setting. Without a profile plist, the function merges
 * `managed-settings.json` followed by alphabetical `managed-settings.d/*.json`
 * files. Later files override earlier values. Unreadable or malformed files
 * are ignored.
 */
export async function forcesClaudeGateway(
  sources: ClaudeManagedSources,
  logger: Logger,
): Promise<boolean> {
  const plists = await Promise.all(sources.plists.map((plist) => readPlist(plist, logger)));
  const policy = plists.find((settings) => settings !== null);
  if (policy !== undefined) {
    return policy.forceLoginMethod === 'gateway';
  }
  const files = await managedSettingsFiles(sources.directory);
  const settings = await Promise.all(files.map((file) => readSettingsFile(file, logger)));
  const merged = Object.assign({}, ...settings) as Record<string, unknown>;
  return merged.forceLoginMethod === 'gateway';
}

/** Returns the managed settings files in merge order. */
async function managedSettingsFiles(directory: string): Promise<string[]> {
  const dropInDirectory = path.join(directory, DROP_IN_DIRECTORY);
  const dropIns = await fsp.readdir(dropInDirectory).catch(() => []);
  return [
    path.join(directory, MANAGED_FILE),
    ...dropIns
      .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
      .sort()
      .map((name) => path.join(dropInDirectory, name)),
  ];
}

/** Reads a settings file as a JSON object, or returns `null` when it is missing, unreadable, or invalid. */
async function readSettingsFile(
  filePath: string,
  logger: Logger,
): Promise<Record<string, unknown> | null> {
  const contents = await fsp.readFile(filePath, 'utf-8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      logger.warn(
        { filePath, reason: error.message },
        'Could not read Claude Code managed settings',
      );
    }
    return null;
  });
  return contents === null ? null : settingsObject(contents, filePath, logger);
}

/** Reads a plist as a JSON object through `plutil`, or returns `null` when it is missing, unreadable, or invalid. */
async function readPlist(
  filePath: string,
  logger: Logger,
): Promise<Record<string, unknown> | null> {
  if (!(await pathExists(filePath))) {
    return null;
  }
  const output = await execCommand('/usr/bin/plutil', [
    '-convert',
    'json',
    '-o',
    '-',
    '--',
    filePath,
  ]).catch((error: Error) => {
    logger.warn({ filePath, reason: error.message }, 'Could not read Claude Code managed settings');
    return null;
  });
  return output === null ? null : settingsObject(output, filePath, logger);
}

function settingsObject(
  contents: string,
  filePath: string,
  logger: Logger,
): Record<string, unknown> | null {
  const parsed = safeJSONParse(contents);
  if (!isJSONObject(parsed)) {
    logger.warn({ filePath }, 'Ignoring Claude Code managed settings that are not a JSON object');
    return null;
  }
  return parsed;
}
