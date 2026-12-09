import { ts } from '@noemata/tinyschema';
import {
  agentModelOptionSchema,
  agentEffortLevelSchema,
  type AgentEffortLevel,
  type AgentModelOption,
} from '@noemata/specs/model/agent/model_option.ts';

/** Configuration shared by coding agent providers. */
export interface AgentConfig {
  /** Models shown in the selector. Omit to use models reported by the provider. */
  models?: AgentModelOption[];
  /** Model selected in a browser that has stored no selection. Omit to use the provider's default. */
  default_model?: string;
  /**
   * Working directory for agent turns. Omit to use the project directory.
   */
  cwd?: string;
  /**
   * Absolute path to the provider's executable. Omit to find it on the server's `PATH`.
   */
  executable_path?: string;
  /**
   * Maximum number of concurrent turns. Extra prompts wait for a free slot.
   * Defaults to 4.
   */
  max_concurrent_turns?: number;
}

export const DEFAULT_MAX_CONCURRENT_TURNS = 4;

/** Claude Code settings. */
export interface ClaudeCodeAgentConfig extends AgentConfig {
  /** Default reasoning effort when a prompt does not select one. */
  default_effort?: Extract<AgentEffortLevel, 'low' | 'medium' | 'high' | 'xhigh' | 'max'>;
  /** Claude Code permission mode. Defaults to auto. */
  permission_mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'dontAsk' | 'auto';
  /**
   * Adds an action that opens a conversation in Claude Desktop through its
   * `claude://` link, from the browser. Omit or set `false` to hide the action.
   */
  open_in_desktop?: boolean;
}

/** Pi SDK settings; no executable is launched. */
export interface PiAgentConfig extends Omit<AgentConfig, 'executable_path'> {
  /** Default thinking effort when a prompt does not select one. */
  default_effort?: Exclude<AgentEffortLevel, 'ultra'>;
}

/** Agent settings copied from project config into the API server config. */
export interface AgentsConfig {
  claude_code?: ClaudeCodeAgentConfig;
  codex?: CodexAgentConfig;
  pi?: PiAgentConfig;
}

/** Workspace-write permissions passed to Codex. */
export interface CodexWorkspaceWriteConfig {
  /** Allow command network access. Defaults to true. */
  network_access?: boolean;
  /** Additional writable directories. Defaults to an empty list. */
  writable_roots?: string[];
}

/** Native Codex policy for requesting approval. */
export type CodexApprovalPolicy =
  | 'untrusted'
  | 'on-request'
  | 'never'
  | {
      granular: {
        sandbox_approval: boolean;
        rules: boolean;
        mcp_elicitations: boolean;
        request_permissions?: boolean;
        skill_approval?: boolean;
      };
    };

/** Codex permissions selected by a named profile or sandbox mode. */
export type CodexAgentConfig = AgentConfig & {
  /** Default reasoning effort when a prompt does not select one. */
  default_effort?: AgentEffortLevel;
  /** Native approval policy. Defaults to never. */
  approval_policy?: CodexApprovalPolicy;
  /** Native approval reviewer. Defaults to user; the panel declines user-routed requests. */
  approvals_reviewer?: 'user' | 'auto_review';
} & (
    | {
        sandbox_mode?: 'workspace-write';
        sandbox_workspace_write?: CodexWorkspaceWriteConfig;
      }
    | { sandbox_mode: 'read-only' | 'danger-full-access' }
    | {
        /** Named permission profile from the server host's Codex configuration. */
        permission_profile: string;
      }
  );

const agentConfigFields = {
  models: ts.array(agentModelOptionSchema),
  default_model: ts.string(),
  cwd: ts.string(),
  executable_path: ts.string(),
  max_concurrent_turns: ts.number({ minimum: 1 }),
};

const piAgentConfigSchema = ts.exact<PiAgentConfig>()(
  ts.object(
    {
      models: agentConfigFields.models,
      default_model: agentConfigFields.default_model,
      cwd: agentConfigFields.cwd,
      max_concurrent_turns: agentConfigFields.max_concurrent_turns,
      default_effort: ts.string({
        enum: ts.enum('none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'),
      }),
    },
    { additionalProperties: false },
  ),
);

const claudeCodeAgentConfigSchema = ts.exact<ClaudeCodeAgentConfig>()(
  ts.object(
    {
      ...agentConfigFields,
      open_in_desktop: ts.boolean(),
      default_effort: ts.string({ enum: ts.enum('low', 'medium', 'high', 'xhigh', 'max') }),
      permission_mode: ts.string({
        enum: ts.enum('default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto'),
      }),
    },
    { additionalProperties: false },
  ),
);

const codexApprovalPolicySchema = ts.exact<CodexApprovalPolicy>()(
  ts.oneOf([
    ts.string({ enum: ts.enum('untrusted', 'on-request', 'never') }),
    ts.robject(
      {
        granular: ts.object(
          {
            sandbox_approval: ts.boolean(),
            rules: ts.boolean(),
            mcp_elicitations: ts.boolean(),
            request_permissions: ts.boolean(),
            skill_approval: ts.boolean(),
          },
          {
            required: ['sandbox_approval', 'rules', 'mcp_elicitations'],
            additionalProperties: false,
          },
        ),
      },
      { additionalProperties: false },
    ),
  ]),
);

const codexConfigFields = {
  ...agentConfigFields,
  default_effort: agentEffortLevelSchema,
  approval_policy: codexApprovalPolicySchema,
  approvals_reviewer: ts.string({ enum: ts.enum('user', 'auto_review') }),
};

export const codexAgentConfigSchema = ts.exact<CodexAgentConfig>()(
  ts.oneOf([
    ts.object(
      { ...codexConfigFields, permission_profile: ts.string({ minLength: 1 }) },
      { required: ['permission_profile'], additionalProperties: false },
    ),
    ts.object(
      {
        ...codexConfigFields,
        sandbox_mode: ts.string('workspace-write'),
        sandbox_workspace_write: ts.object(
          {
            network_access: ts.boolean(),
            writable_roots: ts.array(ts.string()),
          },
          { additionalProperties: false },
        ),
      },
      { additionalProperties: false },
    ),
    ts.object(
      {
        ...codexConfigFields,
        sandbox_mode: ts.string({ enum: ts.enum('read-only', 'danger-full-access') }),
      },
      { required: ['sandbox_mode'], additionalProperties: false },
    ),
  ]),
);

export const agentsConfigSchema = ts.exact<AgentsConfig>()(
  ts.object(
    {
      claude_code: claudeCodeAgentConfigSchema,
      codex: codexAgentConfigSchema,
      pi: piAgentConfigSchema,
    },
    { additionalProperties: false },
  ),
);
