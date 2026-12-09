import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNullLogger } from '@noemata/integration-sdk/testing';
import {
  claudeManagedSources,
  type ClaudeManagedSources,
  forcesClaudeGateway,
} from './claude_managed_settings.ts';

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-managed-settings-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/** Writes test files under a fresh directory and returns its path. */
function managedDirectory(name: string, files: Record<string, unknown>): string {
  const directory = path.join(root, name);
  for (const [file, contents] of Object.entries(files)) {
    const filePath = path.join(directory, file);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(
      filePath,
      typeof contents === 'string' ? contents : JSON.stringify(contents),
      'utf8',
    );
  }
  return directory;
}

/** Builds an XML plist with one string-valued key. */
function plist(key: string, value: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>${key}</key><string>${value}</string></dict></plist>`;
}

describe('forcesClaudeGateway', () => {
  it('reads forceLoginMethod from the managed settings files in merge order', async () => {
    const gateway = { forceLoginMethod: 'gateway' };
    const claudeAI = { forceLoginMethod: 'claudeai' };
    const cases: Record<string, Record<string, unknown>> = {
      absent: {},
      managed_file: { 'managed-settings.json': gateway },
      drop_in: { 'managed-settings.d/10-login.json': gateway },
      drop_in_overrides_file: {
        'managed-settings.json': gateway,
        'managed-settings.d/10-login.json': claudeAI,
      },
      later_drop_in_wins: {
        'managed-settings.d/10-login.json': claudeAI,
        'managed-settings.d/20-login.json': gateway,
      },
      hidden_and_other_files_ignored: {
        'managed-settings.d/.login.json': gateway,
        'managed-settings.d/login.txt': gateway,
      },
      malformed: { 'managed-settings.json': '{ not json' },
    };
    const results = await Promise.all(
      Object.entries(cases).map(async ([name, files]) => {
        const sources: ClaudeManagedSources = {
          plists: [],
          directory: managedDirectory(name, files),
        };
        return [name, await forcesClaudeGateway(sources, createNullLogger())] as const;
      }),
    );
    expect(Object.fromEntries(results)).toEqual({
      absent: false,
      managed_file: true,
      drop_in: true,
      drop_in_overrides_file: false,
      later_drop_in_wins: true,
      hidden_and_other_files_ignored: false,
      malformed: false,
    });
  });

  it.runIf(process.platform === 'darwin')(
    'reads forceLoginMethod from the first plist that exists before the files',
    async () => {
      const files = managedDirectory('files', {
        'managed-settings.json': { forceLoginMethod: 'gateway' },
      });
      const gatewayPlist = managedDirectory('gateway', {
        'policy.plist': plist('forceLoginMethod', 'gateway'),
      });
      const otherPlist = managedDirectory('other', { 'policy.plist': plist('model', 'opus') });
      const missing = path.join(root, 'missing.plist');
      const check = (plists: string[]) =>
        forcesClaudeGateway({ plists, directory: files }, createNullLogger());
      expect({
        gateway_plist: await check([missing, path.join(gatewayPlist, 'policy.plist')]),
        plist_without_key: await check([path.join(otherPlist, 'policy.plist')]),
      }).toEqual({ gateway_plist: true, plist_without_key: false });
    },
  );
});

describe('claudeManagedSources', () => {
  it('returns the managed settings paths for each platform', () => {
    expect({
      darwin: claudeManagedSources('darwin', 'ada'),
      darwin_without_user: claudeManagedSources('darwin', ''),
      linux: claudeManagedSources('linux', 'ada'),
      win32: claudeManagedSources('win32', 'ada'),
    }).toEqual({
      darwin: {
        plists: [
          '/Library/Managed Preferences/ada/com.anthropic.claudecode.plist',
          '/Library/Managed Preferences/com.anthropic.claudecode.plist',
        ],
        directory: '/Library/Application Support/ClaudeCode',
      },
      darwin_without_user: {
        plists: ['/Library/Managed Preferences/com.anthropic.claudecode.plist'],
        directory: '/Library/Application Support/ClaudeCode',
      },
      linux: { plists: [], directory: '/etc/claude-code' },
      win32: { plists: [], directory: 'C:\\Program Files\\ClaudeCode' },
    });
  });
});
