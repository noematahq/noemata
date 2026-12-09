import fs, { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { type IntegrationContext, getBinaryVersion, which } from '@noemata/integration-sdk';
import { readShippedIntegration } from '@noemata/integration-testing/shipped_manifest.ts';
import {
  makeTestContributeContext,
  type TestContributeContextHandle,
} from '@noemata/integration-sdk/testing';
import { requireDefinition } from '@noemata/integration-sdk/testing';

import type * as SDKModule from '@noemata/integration-sdk';

vi.mock('@noemata/integration-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof SDKModule>();
  return {
    ...actual,
    which: vi.fn(),
    getBinaryVersion: vi.fn(),
  };
});

import definition, { ROLLOUT_FILENAME_REGEX } from './index.ts';

const codexIntegration = requireDefinition(definition);

describe.each<IntegrationContext['platform']>(['darwin', 'linux', 'win32'])(
  'codexIntegration (%s)',
  (platform) => {
    let handle: TestContributeContextHandle;

    beforeEach(() => {
      handle = makeTestContributeContext({ platform });
      delete process.env.CODEX_HOME;
    });

    afterEach(() => {
      handle.cleanup();
      vi.clearAllMocks();
    });

    it('returns available: false when the codex binary is missing', async () => {
      (which as Mock).mockResolvedValue(undefined);
      const result = await codexIntegration.probe(handle.ctx);
      expect(result).toEqual({ available: false });
    });

    it('returns meta with session + config paths under $HOME/.codex when CODEX_HOME is unset', async () => {
      (which as Mock).mockResolvedValue('/usr/local/bin/codex');
      (getBinaryVersion as Mock).mockResolvedValue('0.121.0');

      const result = await codexIntegration.probe(handle.ctx);
      expect(result.available).toBe(true);
      expect(result.meta).toMatchObject({
        binaryPath: '/usr/local/bin/codex',
        version: '0.121.0',
        configPath: path.join(handle.ctx.home, '.codex', 'config.toml'),
        authPath: path.join(handle.ctx.home, '.codex', 'auth.json'),
        sessionsDir: path.join(handle.ctx.home, '.codex', 'sessions'),
        sessionIndexPath: path.join(handle.ctx.home, '.codex', 'session_index.jsonl'),
      });
    });

    it('honors CODEX_HOME for the config and session paths', async () => {
      (which as Mock).mockResolvedValue('/usr/local/bin/codex');
      process.env.CODEX_HOME = path.join(handle.tmpDir, 'codex-home');

      const result = await codexIntegration.probe(handle.ctx);

      expect(result.meta).toMatchObject({
        configPath: path.join(handle.tmpDir, 'codex-home', 'config.toml'),
        authPath: path.join(handle.tmpDir, 'codex-home', 'auth.json'),
        sessionsDir: path.join(handle.tmpDir, 'codex-home', 'sessions'),
        sessionIndexPath: path.join(handle.tmpDir, 'codex-home', 'session_index.jsonl'),
      });
    });

    it('configures the transcript receiver, Codex telemetry, and dashboard frame pack', async () => {
      (which as Mock).mockResolvedValue('/usr/local/bin/codex');
      (getBinaryVersion as Mock).mockResolvedValue('0.121.0');
      const detection = await codexIntegration.probe(handle.ctx);

      const contribution = await codexIntegration.contribute(detection, handle.ctx);

      const receiver = contribution.collector?.receivers?.['file_log/codex'] as {
        include: string[];
        start_at: string;
        max_log_size: string;
        force_flush_period: string;
        resource: Record<string, string>;
        operators: Array<Record<string, unknown>>;
      };
      expect(receiver.include[0]).toContain(path.join('.codex', 'sessions'));
      expect(receiver.include[1]).toContain(path.join('.codex', 'session_index.jsonl'));
      expect(receiver).toMatchObject({
        start_at: 'end',
        max_log_size: '4MiB',
        force_flush_period: '0s',
      });
      expect(receiver.resource).toEqual({ 'service.name': 'codex' });
      expect(receiver.operators.map((operator) => operator.type)).toEqual([
        'json_parser',
        'regex_parser',
        'time_parser',
        'time_parser',
      ]);
      expect(contribution.collector?.pipelines).toEqual({
        logs: {
          receivers: ['file_log/codex'],
          processors: ['transform/codex_transcript'],
        },
      });
      expect(contribution.fileEdits).toHaveLength(1);
      expect(contribution.fileEdits?.[0].path).toBe(
        path.join(handle.ctx.home, '.codex', 'config.toml'),
      );
      expect(await contribution.fileEdits?.[0].compute(null)).toContain(
        `endpoint = "${handle.ctx.otlp.endpoint}/v1/logs"`,
      );
      expect(await contribution.fileEdits?.[0].compute(null)).toContain('log_user_prompt = true');
    });

    it('normalizes native service, surface, session, and event pivots', async () => {
      (which as Mock).mockResolvedValue('/usr/local/bin/codex');
      const detection = await codexIntegration.probe(handle.ctx);
      const contribution = await codexIntegration.contribute(detection, handle.ctx);
      const transform = contribution.collector?.processors?.['transform/codex'] as {
        metric_statements: Array<{ context: string; statements: string[] }>;
        log_statements: Array<{ context: string; statements: string[] }>;
        trace_statements: Array<{ context: string; statements: string[] }>;
      };

      const resourceStatements = transform.log_statements[0].statements.join('\n');
      expect(resourceStatements).toContain('set(resource.attributes["codex.surface"], "desktop")');
      expect(resourceStatements).toContain('attributes["service.name"] == "codex-app-server"');
      expect(resourceStatements).toContain('set(resource.attributes["service.name"], "codex")');

      const logStatements = transform.log_statements[1].statements;
      expect(logStatements).toContain(
        'set(log.attributes["session.id"], log.attributes["conversation.id"]) where resource.attributes["service.name"] == "codex" and log.attributes["conversation.id"] != nil',
      );
      expect(logStatements).toContain(
        'set(log.event_name, log.attributes["event.name"]) where resource.attributes["service.name"] == "codex" and log.attributes["event.name"] != nil',
      );
      expect(logStatements).toContain(
        'set(log.attributes["user.account_id"], log.attributes["account_id"]) where resource.attributes["service.name"] == "codex" and log.attributes["account_id"] != nil',
      );
      expect(logStatements).toContain(
        'set(log.attributes["user.email"], log.attributes["account_email"]) where resource.attributes["service.name"] == "codex" and log.attributes["account_email"] != nil',
      );
      expect(transform.metric_statements[1].context).toBe('datapoint');
      expect(transform.trace_statements[1].context).toBe('span');
      expect(contribution.collector?.basePipelineProcessors).toEqual({
        metrics: ['transform/codex'],
        logs: ['transform/codex'],
        traces: ['transform/codex'],
      });
    });

    it('normalizes transcript session and event pivots on its dedicated pipeline', async () => {
      (which as Mock).mockResolvedValue('/usr/local/bin/codex');
      const detection = await codexIntegration.probe(handle.ctx);
      const contribution = await codexIntegration.contribute(detection, handle.ctx);
      const transform = contribution.collector?.processors?.['transform/codex_transcript'] as {
        error_mode: string;
        log_statements: Array<{ context: string; statements: string[] }>;
      };

      expect(transform.error_mode).toBe('ignore');
      const statements = transform.log_statements[0].statements;
      expect(statements).toContain(
        'set(log.attributes["session.id"], log.attributes["session_id"]) where log.attributes["session_id"] != nil',
      );
      expect(statements).toContain(
        'set(log.attributes["session.id"], log.attributes["id"]) where log.attributes["thread_name"] != nil and log.attributes["id"] != nil',
      );
      const recordTypeName = statements.indexOf(
        'set(log.event_name, Concat(["codex.transcript.", log.attributes["type"]], "")) where log.attributes["type"] != nil',
      );
      expect(recordTypeName).toBeGreaterThanOrEqual(0);
      // Apply the payload type immediately after setting the record-type name.
      expect(statements[recordTypeName + 1]).toBe(
        'set(log.event_name, Concat([log.event_name, log.attributes["payload"]["type"]], ".")) where log.attributes["type"] != nil and IsMap(log.attributes["payload"]) and log.attributes["payload"]["type"] != nil',
      );
      expect(statements).toContain(
        'set(instrumentation_scope.name, "com.openai.codex.transcript")',
      );
    });

    it('stamps local OAuth identity onto transcript records', async () => {
      (which as Mock).mockResolvedValue('/usr/local/bin/codex');
      const codexHome = path.join(handle.ctx.home, '.codex');
      fs.mkdirSync(codexHome, { recursive: true });
      fs.writeFileSync(
        path.join(codexHome, 'auth.json'),
        JSON.stringify({
          tokens: {
            account_id: 'account-1',
            id_token: testJwt({
              email: 'someone@example.com',
              'https://api.openai.com/auth': {
                user_id: 'user-1',
                organizations: [{ id: 'org-1', is_default: true }],
              },
            }),
          },
        }),
      );
      const detection = await codexIntegration.probe(handle.ctx);
      const contribution = await codexIntegration.contribute(detection, handle.ctx);
      const transform = contribution.collector?.processors?.['transform/codex_transcript'] as {
        log_statements: Array<{ statements: string[] }>;
      };

      expect(transform.log_statements[0].statements.slice(-4)).toEqual([
        'set(log.attributes["user.id"], "user-1")',
        'set(log.attributes["user.account_id"], "account-1")',
        'set(log.attributes["user.email"], "someone@example.com")',
        'set(log.attributes["organization.id"], "org-1")',
      ]);
    });

    it('configures Codex with an otlp-grpc exporter when the collector uses grpc', async () => {
      handle = makeTestContributeContext({
        platform,
        otlp: { endpoint: 'http://collector:4317', protocol: 'grpc' },
      });
      (which as Mock).mockResolvedValue('/usr/local/bin/codex');
      (getBinaryVersion as Mock).mockResolvedValue('0.121.0');
      const detection = await codexIntegration.probe(handle.ctx);
      const contribution = await codexIntegration.contribute(detection, handle.ctx);
      expect(await contribution.fileEdits?.[0].compute(null)).toContain(
        '[otel.exporter.otlp-grpc]',
      );
    });

    it('contributes Codex files when Codex is unavailable', async () => {
      const contribution = await codexIntegration.contribute({ available: false }, handle.ctx);
      expect(contribution.collector?.receivers).toHaveProperty('file_log/codex');
      expect(contribution.fileEdits?.[0].path).toBe(
        path.join(handle.ctx.home, '.codex', 'config.toml'),
      );
    });

    it('ships its frame pack through the manifest', async () => {
      const { manifest } = await readShippedIntegration('codex');
      expect(manifest.frames).toBe('./codex/frames');
      expect(existsSync(path.resolve(import.meta.dirname, '../frames'))).toBe(true);
    });
  },
);

describe('ROLLOUT_FILENAME_REGEX', () => {
  /** The collector compiles this with Go's RE2, which writes named groups as `(?P<…>)`. */
  const pattern = new RegExp(ROLLOUT_FILENAME_REGEX.replaceAll('(?P<', '(?<'));
  const sessionId = '01a03a9c-ec7d-79b1-a9e6-57d296533e78';

  it.each([
    ['a fresh thread', `rollout-2026-08-25T22-29-17-${sessionId}.jsonl`],
    [
      'a thread continued after a rollback',
      `rollout-2026-08-25T22-30-08-${sessionId}_01a03a9d-b429-7381-9743-b4c9e6f78e2c.jsonl`,
    ],
    [
      'a thread continued twice',
      `rollout-2026-08-25T22-31-00-${sessionId}_01a03a9d-b429-7381-9743-b4c9e6f78e2c` +
        '_01a03a9e-1111-7381-9743-b4c9e6f78e2c.jsonl',
    ],
  ])('captures the session id from the rollout of %s', (_case, fileName) => {
    expect(pattern.exec(fileName)?.groups?.session_id).toBe(sessionId);
  });

  it.each([
    ['the session index', 'session_index.jsonl'],
    ['a name that continues past `.jsonl`', `rollout-2026-08-25T22-29-17-${sessionId}.jsonl.1`],
    ['a truncated session id', 'rollout-2026-08-25T22-29-17-01a03a9c.jsonl'],
  ])('does not match %s', (_case, fileName) => {
    expect(pattern.test(fileName)).toBe(false);
  });
});

function testJwt(payload: Record<string, unknown>): string {
  return `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
}
