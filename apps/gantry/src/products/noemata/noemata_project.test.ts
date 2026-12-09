import { describe, expect, it } from 'vitest';
import { parse } from 'dotenv';
import { UnrepresentableEnvValueError } from '../product_errors.ts';
import {
  buildNoemataProject,
  buildNoemataProjectEnv,
  serializeNoemataProjectEnv,
} from './noemata_project.ts';

const CH = {
  host: 'localhost',
  httpPort: 8123,
  nativePort: 9000,
  database: 'default',
  authentication: 'none',
} as const;

describe('buildNoemataProject', () => {
  // Locks the on-disk wire shape. The CLI's config surface is snake_case and
  // its `external` variant is closed (`additionalProperties: false`), so a
  // drifted key is rejected at `up`; pinning the whole object here makes any
  // intentional change a visible diff rather than a silent one.
  it('emits the project gantry stands up', () => {
    expect(buildNoemataProject({ ch: CH, port: 3000 })).toEqual({
      db: {
        clickhouse: {
          external: {
            hosts: 'http://localhost:8123',
            native_port: 9000,
            default_database: 'default',
          },
        },
      },
      app: { local: { port: 3000, tls: 'mkcert' } },
      fs: { local: {} },
    });
  });

  it("writes gantry's ClickHouse account as the current user and the instance identity", () => {
    const env = { NOEMATA_CH_USER: 'bench', NOEMATA_CH_PASSWORD: 's3cret' };
    expect({
      none: buildNoemataProjectEnv(CH, env),
      password: buildNoemataProjectEnv({ ...CH, authentication: 'password' }, env),
    }).toEqual({
      none: {
        NOEMATA_USERNAME: 'default',
        NOEMATA_PASSWORD: '',
        NOEMATA_INSTANCE_IDENTITY_USERNAME: 'default',
        NOEMATA_INSTANCE_IDENTITY_PASSWORD: '',
      },
      password: {
        NOEMATA_USERNAME: 'bench',
        NOEMATA_PASSWORD: 's3cret',
        NOEMATA_INSTANCE_IDENTITY_USERNAME: 'bench',
        NOEMATA_INSTANCE_IDENTITY_PASSWORD: 's3cret',
      },
    });
  });
});

describe('serializeNoemataProjectEnv', () => {
  it('writes passwords that dotenv reads back unchanged', () => {
    const passwords = {
      PLAIN: 'plain',
      EMPTY: '',
      SPACE_AND_HASH: ' lead #hash ',
      SINGLE_QUOTE: "sq'uote",
      DOUBLE_QUOTE: 'dq"uote',
      BOTH_QUOTES: `bo'th"`,
      BACKSLASH: 'back\\slash',
      // Double quotes would turn the two characters `\n` into a newline.
      QUOTE_AND_ESCAPE: "sq'and\\n",
      QUOTE_AND_NEWLINE: "sq'new\nline",
      QUOTE_AND_BACKTICK: "sq'bt`ick",
      DOLLAR: 'do$llar',
    };
    expect(parse(serializeNoemataProjectEnv(passwords))).toEqual(passwords);
  });

  it('refuses a value that no quoting carries, without printing it', () => {
    const value = 'a\'#b`"\\n';
    try {
      serializeNoemataProjectEnv({ NOEMATA_PASSWORD: value });
      expect.unreachable('expected an UnrepresentableEnvValueError');
    } catch (error) {
      expect(UnrepresentableEnvValueError.is(error) && error.key).toBe('NOEMATA_PASSWORD');
      expect(String(error)).not.toContain(value);
    }
  });
});
