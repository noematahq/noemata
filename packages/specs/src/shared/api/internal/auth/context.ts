import { ts } from '@noemata/tinyschema';
import { oats } from '@noemata/tinyschema/oats';
import {
  agentEffortLevelSchema,
  type AgentEffortLevel,
} from '../../../model/agent/model_option.ts';
import {
  agentCapabilitySchema,
  type AgentCapability,
} from '../../../model/agent/agent_capability.ts';
import {
  agentProviderIdSchema,
  type AgentProviderId,
} from '../../../model/agent/agent_provider.ts';
import {
  fileLayerDescriptionDTOSchema,
  type FileLayerDescriptionDTO,
} from '../../working_directory/working_directory_specs.ts';
import {
  clickHouseQuerySettingsConfigSchema,
  clickHouseReadOnlyLevelSchema,
  type ClickHouseQuerySettingsConfig,
  type ClickHouseReadOnlyLevel,
} from '../../../model/db/clickhouse_query_settings.ts';
import { defaultErrorResponsesForUnauthenticatedEndpoints } from '../../common/errors.ts';
import type { CurrentUserResponse } from './current_user.ts';
import { currentUserResponseSchema } from './current_user.ts';

interface ClickHouseDeploymentInfo {
  clickhouse: {
    /** Deployment database that holds the rollup targets this browser reads. */
    database: string;
    /** Query request timeout in seconds (from the server's db config); bounds the browser client and the default `max_execution_time`. */
    request_timeout?: number;
    /** The `readonly` level of the browser engine's queries (from the server's db config). */
    readonly: ClickHouseReadOnlyLevel;
    /** The `_cluster_name` value of the browser engine's views (from the server's db config). */
    cluster: string;
    /** Settings the browser engine sends with every query (from the server's db config). */
    query_settings?: ClickHouseQuerySettingsConfig;
    /** Queries this tab's channel keeps in flight (from the server's db config); unset means no cap. */
    max_client_connections?: number;
  };
}

/** One enabled provider's composer defaults. */
export interface AgentProviderContext {
  provider: AgentProviderId;
  /** Preselected model; omit to use the agent's own default. */
  default_model?: string;
  /** Initial reasoning effort when the browser has no saved selection. */
  default_effort?: AgentEffortLevel;
  /** Operations the provider offers beyond prompting. */
  capabilities: AgentCapability[];
}

/** Available providers; present only for disk-backed workspaces with an enabled agent. */
export interface AgentContext {
  providers: AgentProviderContext[];
}

/**
 * The workspace's location on disk, when the draft is on disk (`local`, and
 * `remote` with `disk: true`). It is absent for a `remote` draft in the file
 * store, whose files have no path on disk. Its presence only tells the
 * browser whether a workspace path can be resolved to an absolute path. The
 * `writes` scopes of {@link AuthContextResponse.file_layers} list the paths
 * that accept writes.
 */
export interface WorkingDirectoryContext {
  absolute_path?: string;
}

export interface AuthContextResponse {
  authenticated: boolean;
  methods: {
    /** Whether the server accepts a sign-in with a username and password (the `sign_in` method of `api.authentication`). */
    basic: boolean;
  };
  deployment: ClickHouseDeploymentInfo;
  /** Stable cache partition for the resolved workspace; contains no credentials. */
  file_cache: { scope: string };
  /** The file layers of the user's working directory, highest precedence first. */
  file_layers: FileLayerDescriptionDTO[];
  user: CurrentUserResponse['user'];
  agent?: AgentContext;
  working_directory?: WorkingDirectoryContext;
}

const authContextResponseSchema = ts.exact<AuthContextResponse>()(
  ts.allOf([
    ts.robject({
      authenticated: ts.boolean(),
      methods: ts.robject({
        basic: ts.boolean(),
      }),
      file_cache: ts.robject({ scope: ts.string() }),
      file_layers: ts.array(fileLayerDescriptionDTOSchema),
      deployment: ts.oneOf([
        ts.robject({
          clickhouse: ts.object(
            {
              database: ts.string(),
              request_timeout: ts.number(),
              readonly: clickHouseReadOnlyLevelSchema,
              cluster: ts.string(),
              query_settings: clickHouseQuerySettingsConfigSchema,
              max_client_connections: ts.number({ minimum: 1 }),
            },
            { required: ['database', 'readonly', 'cluster'] },
          ),
        }),
      ]),
    }),
    ts.object({
      agent: ts.robject({
        providers: ts.array(
          ts.object(
            {
              provider: agentProviderIdSchema,
              default_model: ts.string(),
              default_effort: agentEffortLevelSchema,
              capabilities: ts.array(agentCapabilitySchema),
            },
            { required: ['provider', 'capabilities'], additionalProperties: false },
          ),
        ),
      }),
      working_directory: ts.object(
        { absolute_path: ts.string() },
        { required: [], additionalProperties: false },
      ),
    }),
    currentUserResponseSchema,
  ]),
);

export const ContextSpec = oats.path({
  description: 'Get authentication context and deployment summary',
  get: oats.operation({
    responses: oats.responses({
      '200': oats.response({
        description: 'Authentication context retrieved successfully',
        content: oats.json({
          schema: authContextResponseSchema,
        }),
      }),
      ...defaultErrorResponsesForUnauthenticatedEndpoints,
    }),
  }),
});
