import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNullLogger } from '@noemata/integration-sdk/testing';
import { readClaudeIdentity } from './claude_identity.ts';

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-identity-'));
  fs.writeFileSync(
    path.join(root, '.claude.json'),
    JSON.stringify({
      userID: 'installation-id',
      oauthAccount: { emailAddress: 'earlier@example.com', organizationUuid: 'org' },
    }),
    'utf8',
  );
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('readClaudeIdentity', () => {
  it('reads no identity when managed settings force a Claude apps gateway sign-in', async () => {
    const directory = path.join(root, 'managed');
    fs.mkdirSync(directory);
    const identity = () => readClaudeIdentity(root, { plists: [], directory }, createNullLogger());

    const withoutGateway = await identity();
    fs.writeFileSync(
      path.join(directory, 'managed-settings.json'),
      JSON.stringify({ forceLoginMethod: 'gateway' }),
      'utf8',
    );
    expect({ withoutGateway, withGateway: await identity() }).toEqual({
      withoutGateway: [
        ['user.id', 'installation-id'],
        ['user.email', 'earlier@example.com'],
        ['organization.id', 'org'],
      ],
      withGateway: [],
    });
  });
});
