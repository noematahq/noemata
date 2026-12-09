import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createNullLogger } from '@noemata/integration-sdk/testing';
import { codexIdentityStatements, readCodexIdentity } from './codex_identity.ts';

const AUTH_CLAIMS_KEY = 'https://api.openai.com/auth';
const PROFILE_CLAIMS_KEY = 'https://api.openai.com/profile';

describe('Codex identity', () => {
  let tempDir: string;
  let authPath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noemata-codex-identity-'));
    authPath = path.join(tempDir, 'auth.json');
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('reads account, user, email, and default organization claims without retaining tokens', async () => {
    writeAuth({
      tokens: {
        account_id: 'account-1',
        id_token: jwt({
          email: 'someone@example.com',
          [AUTH_CLAIMS_KEY]: {
            user_id: 'user-1',
            organizations: [
              { id: 'org-other', is_default: false },
              { id: 'org-default', is_default: true },
            ],
          },
        }),
        access_token: 'secret-access-token',
        refresh_token: 'secret-refresh-token',
      },
    });

    expect(await readCodexIdentity(authPath, createNullLogger())).toEqual([
      ['user.id', 'user-1'],
      ['user.account_id', 'account-1'],
      ['user.email', 'someone@example.com'],
      ['organization.id', 'org-default'],
    ]);
  });

  it('falls back to access-token user and profile claims', async () => {
    writeAuth({
      tokens: {
        access_token: jwt({
          [AUTH_CLAIMS_KEY]: { user_id: 'access-user' },
          [PROFILE_CLAIMS_KEY]: { email: 'access@example.com' },
        }),
      },
    });

    expect(await readCodexIdentity(authPath, createNullLogger())).toEqual([
      ['user.id', 'access-user'],
      ['user.email', 'access@example.com'],
    ]);
  });

  it('uses the sole organization when no default flag is present', async () => {
    writeAuth({
      tokens: {
        id_token: jwt({
          [AUTH_CLAIMS_KEY]: { organizations: [{ id: 'only-org' }] },
        }),
      },
    });

    expect(await readCodexIdentity(authPath, createNullLogger())).toEqual([
      ['organization.id', 'only-org'],
    ]);
  });

  it.each([
    ['a missing file', undefined],
    ['invalid JSON', '{not json'],
    ['a malformed token', JSON.stringify({ tokens: { id_token: 'not-a-jwt' } })],
  ])('degrades to no identity for %s', async (_, contents) => {
    if (contents !== undefined) {
      fs.writeFileSync(authPath, contents, 'utf8');
    }
    expect(await readCodexIdentity(authPath, createNullLogger())).toEqual([]);
  });

  it('escapes OTTL strings and drops control characters', async () => {
    writeAuth({
      tokens: {
        account_id: 'account\ninvalid',
        id_token: jwt({ email: 'quoted"email@example.com' }),
      },
    });

    const identity = await readCodexIdentity(authPath, createNullLogger());
    expect(codexIdentityStatements(identity)).toEqual([
      'set(log.attributes["user.email"], "quoted\\"email@example.com")',
    ]);
  });

  function writeAuth(value: unknown): void {
    fs.writeFileSync(authPath, JSON.stringify(value), 'utf8');
  }
});

function jwt(payload: Record<string, unknown>): string {
  return `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
}
