import path from 'node:path';
import {
  defineIntegration,
  getBinaryVersion,
  type ProbeResult,
  quotedString,
  which,
} from '@noemata/integration-sdk';
import { codexIdentityStatements, readCodexIdentity } from './codex_identity.ts';
import { computeCodexOtelConfigEdit } from './codex_otel_config.ts';

const CANONICAL_SERVICE_NAME = 'codex';
const TRANSCRIPT_SCOPE_NAME = 'com.openai.codex.transcript';

/**
 * Rollout transcripts are named `rollout-<timestamp>-<session id>.jsonl`. A
 * thread that is rolled back or forked continues in a new file that keeps the
 * session id and appends the new rollout's id. The trailing `_<uuid>` segments
 * are matched but not captured, so `session_id` holds the thread's id.
 */
export const ROLLOUT_FILENAME_REGEX =
  '^rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-' +
  '(?P<session_id>[0-9a-fA-F-]{36})(?:_[0-9a-fA-F-]{36})*\\.jsonl$';

const SERVICE_SURFACES: Record<string, string[]> = {
  cli: ['codex_cli_rs', 'codex-tui', 'codex-cli'],
  exec: ['codex_exec'],
  sdk: ['codex_sdk_ts', 'codex-app-server-sdk'],
  desktop: ['codex-app-server'],
  mcp: ['codex_mcp_server'],
  ide: ['codex_vscode'],
};

const SERVICE_NAME_REWRITE_STATEMENTS = [
  ...Object.entries(SERVICE_SURFACES).map(([surface, serviceNames]) => {
    const condition = serviceNames
      .map((serviceName) => `resource.attributes["service.name"] == "${serviceName}"`)
      .join(' or ');
    return `set(resource.attributes["codex.surface"], "${surface}") where ${condition}`;
  }),
  `set(resource.attributes["service.name"], "${CANONICAL_SERVICE_NAME}") where resource.attributes["codex.surface"] != nil`,
];

/** Copies `conversation.id` to `session.id` on Codex records in the given OTTL context. */
function sessionIDAliasStatement(context: 'datapoint' | 'log' | 'span'): string {
  return (
    `set(${context}.attributes["session.id"], ${context}.attributes["conversation.id"]) where ` +
    `resource.attributes["service.name"] == "${CANONICAL_SERVICE_NAME}" and ${context}.attributes["conversation.id"] != nil`
  );
}

const NATIVE_LOG_NORMALIZE_STATEMENTS = [
  sessionIDAliasStatement('log'),
  `set(log.event_name, log.attributes["event.name"]) where resource.attributes["service.name"] == "${CANONICAL_SERVICE_NAME}" and log.attributes["event.name"] != nil`,
  `set(log.attributes["user.account_id"], log.attributes["account_id"]) where resource.attributes["service.name"] == "${CANONICAL_SERVICE_NAME}" and log.attributes["account_id"] != nil`,
  `set(log.attributes["user.email"], log.attributes["account_email"]) where resource.attributes["service.name"] == "${CANONICAL_SERVICE_NAME}" and log.attributes["account_email"] != nil`,
];

/** Encodes rollout event names as `codex.transcript.<type>[.<payload.type>]`. */
const TRANSCRIPT_NORMALIZE_STATEMENTS = [
  'set(log.attributes["session.id"], log.attributes["session_id"]) where log.attributes["session_id"] != nil',
  'set(log.attributes["session.id"], log.attributes["id"]) where log.attributes["thread_name"] != nil and log.attributes["id"] != nil',
  'delete_key(log.attributes, "session_id")',
  'set(log.event_name, Concat(["codex.transcript.", log.attributes["type"]], "")) where log.attributes["type"] != nil',
  'set(log.event_name, Concat([log.event_name, log.attributes["payload"]["type"]], ".")) where log.attributes["type"] != nil and IsMap(log.attributes["payload"]) and log.attributes["payload"]["type"] != nil',
  'set(log.event_name, "codex.session_index") where log.attributes["thread_name"] != nil',
  `set(instrumentation_scope.name, "${TRANSCRIPT_SCOPE_NAME}")`,
];

interface CodexMeta {
  /** Present when the Codex CLI is available during detection. */
  binaryPath?: string;
  version?: string;
  configPath: string;
  authPath: string;
  sessionsDir: string;
  sessionIndexPath: string;
}

export default defineIntegration({
  async probe(ctx): Promise<ProbeResult<CodexMeta>> {
    const binaryPath = await which('codex');
    if (!binaryPath) {
      return { available: false };
    }
    const version = await getBinaryVersion('codex');
    const codexHome = process.env.CODEX_HOME ?? path.join(ctx.home, '.codex');
    return {
      available: true,
      detail: `binary at ${binaryPath}${version ? ` v${version}` : ''}`,
      meta: {
        binaryPath,
        version,
        configPath: path.join(codexHome, 'config.toml'),
        authPath: path.join(codexHome, 'auth.json'),
        sessionsDir: path.join(codexHome, 'sessions'),
        sessionIndexPath: path.join(codexHome, 'session_index.jsonl'),
      },
    };
  },

  async contribute(probe, ctx) {
    const codexHome = process.env.CODEX_HOME ?? path.join(ctx.home, '.codex');
    const meta: CodexMeta = probe.meta ?? {
      configPath: path.join(codexHome, 'config.toml'),
      authPath: path.join(codexHome, 'auth.json'),
      sessionsDir: path.join(codexHome, 'sessions'),
      sessionIndexPath: path.join(codexHome, 'session_index.jsonl'),
    };
    const identity = await readCodexIdentity(meta.authPath, ctx.logger);

    return {
      collector: {
        receivers: {
          'file_log/codex': {
            include: [path.join(meta.sessionsDir, '**', 'rollout-*.jsonl'), meta.sessionIndexPath],
            start_at: 'end',
            // Response items can contain large tool results. Keep the reader
            // bounded while allowing records above filelog's 1 MiB default.
            max_log_size: '4MiB',
            // Rollout and session-index records are complete only after their
            // newline, so an actively written final line must remain buffered.
            force_flush_period: '0s',
            resource: {
              'service.name': CANONICAL_SERVICE_NAME,
            },
            operators: [
              { type: 'json_parser' },
              {
                type: 'regex_parser',
                if: 'attributes["log.file.name"] matches "^rollout-"',
                parse_from: 'attributes["log.file.name"]',
                regex: ROLLOUT_FILENAME_REGEX,
              },
              {
                type: 'time_parser',
                if: 'attributes?.timestamp != nil',
                parse_from: 'attributes.timestamp',
                layout_type: 'gotime',
                layout: quotedString('2006-01-02T15:04:05.000Z'),
              },
              {
                type: 'time_parser',
                if: 'attributes?.updated_at != nil',
                parse_from: 'attributes.updated_at',
                layout_type: 'gotime',
                layout: quotedString('2006-01-02T15:04:05.999999Z'),
              },
            ],
          },
        },
        pipelines: {
          logs: {
            receivers: ['file_log/codex'],
            processors: ['transform/codex_transcript'],
          },
        },
        processors: {
          'transform/codex': {
            error_mode: 'ignore',
            metric_statements: [
              { context: 'resource', statements: SERVICE_NAME_REWRITE_STATEMENTS },
              { context: 'datapoint', statements: [sessionIDAliasStatement('datapoint')] },
            ],
            log_statements: [
              { context: 'resource', statements: SERVICE_NAME_REWRITE_STATEMENTS },
              { context: 'log', statements: NATIVE_LOG_NORMALIZE_STATEMENTS },
            ],
            trace_statements: [
              { context: 'resource', statements: SERVICE_NAME_REWRITE_STATEMENTS },
              { context: 'span', statements: [sessionIDAliasStatement('span')] },
            ],
          },
          'transform/codex_transcript': {
            error_mode: 'ignore',
            log_statements: [
              {
                context: 'log',
                statements: [
                  ...TRANSCRIPT_NORMALIZE_STATEMENTS,
                  ...codexIdentityStatements(identity),
                ],
              },
            ],
          },
        },
        basePipelineProcessors: {
          metrics: ['transform/codex'],
          logs: ['transform/codex'],
          traces: ['transform/codex'],
        },
      },
      fileEdits: [
        {
          path: meta.configPath,
          description: 'Point Codex native OTLP telemetry at noemata',
          compute: (current) => computeCodexOtelConfigEdit(current, ctx.otlp),
        },
      ],
    };
  },
});
