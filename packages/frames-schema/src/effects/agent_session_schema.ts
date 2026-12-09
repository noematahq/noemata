import { ts, type Definition, type Schema } from '@noemata/tinyschema';
import {
  type Expressible,
  expressibleStringSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { workflowsDocument } from '../schema_documents.ts';
import { effectSourceSchema, type EffectSource } from './effect_source.ts';

/** The settings of one agent driver in `@expr/agent_session`. */
export interface AgentSessionSettings<TEffort extends string> {
  /**
   * The prompt of the session's first turn. A string is the prompt of every
   * session. `@expr/handlebars` without a `from` renders once per row of the
   * input table, with the row's columns as its variables.
   */
  prompt: Expressible<string>;
  /** The session's title in the agent panel, evaluated like `prompt`. The agent names the session when absent. */
  title?: Expressible<string>;
  /** Model ID of the first turn. Defaults to the agent's configured default model. */
  model?: string;
  /** Effort of the first turn. Defaults to the agent's configured `default_effort`. */
  effort?: TEffort;
}

export type ClaudeCodeSessionEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type PiSessionEffort = 'none' | 'minimal' | ClaudeCodeSessionEffort;
export type CodexSessionEffort = PiSessionEffort | 'ultra';

/** The agent that runs the session, with that agent's settings. */
export type AgentSessionDriver =
  | { claude_code: AgentSessionSettings<ClaudeCodeSessionEffort> }
  | { codex: AgentSessionSettings<CodexSessionEffort> }
  | { pi: AgentSessionSettings<PiSessionEffort> };

/** The drivers `@expr/agent_session` accepts. Each is a provider under `agents` in the project config. */
export type AgentSessionDriverId = AgentSessionDriver extends infer D
  ? D extends unknown
    ? keyof D
    : never
  : never;

/** A source and a driver, as a tuple or as an object with `from` beside the driver. */
export type AgentSessionInput =
  [EffectSource, AgentSessionDriver] | ({ from: EffectSource } & AgentSessionDriver);

function settingsSchema<TEffort extends string>(
  name: string,
  efforts: readonly TEffort[],
): Definition<AgentSessionSettings<TEffort>> {
  return workflowsDocument.def(
    name,
    ts.object(
      {
        prompt: ts.lazy(() => expressibleStringSchema),
        title: ts.lazy(() => expressibleStringSchema),
        model: ts.string({ minLength: 1 }),
        effort: ts.string({ enum: [...efforts] }),
      },
      { required: ['prompt'], additionalProperties: false },
    ),
  ) as Definition<AgentSessionSettings<TEffort>>;
}

const CLAUDE_CODE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const PI_EFFORTS = ['none', 'minimal', ...CLAUDE_CODE_EFFORTS] as const;
const CODEX_EFFORTS = [...PI_EFFORTS, 'ultra'] as const;

const claudeCodeSettingsSchema = settingsSchema('ClaudeCodeSessionSettings', CLAUDE_CODE_EFFORTS);
const codexSettingsSchema = settingsSchema('CodexSessionSettings', CODEX_EFFORTS);
const piSettingsSchema = settingsSchema('PiSessionSettings', PI_EFFORTS);

const agentSessionDriverSchema: Schema<AgentSessionDriver> = ts.taggedUnion([
  ts.robject({ claude_code: claudeCodeSettingsSchema }, { additionalProperties: false }),
  ts.robject({ codex: codexSettingsSchema }, { additionalProperties: false }),
  ts.robject({ pi: piSettingsSchema }, { additionalProperties: false }),
]);

/** The driver beside `from`: the tagged union admits one key, so each driver gets its own object form. */
function agentSessionInputSchema(): Schema<AgentSessionInput> {
  const from = ts.lazy(() => effectSourceSchema);
  return ts.oneOf([
    ts.tuple([from, agentSessionDriverSchema]),
    ts.robject({ from, claude_code: claudeCodeSettingsSchema }, { additionalProperties: false }),
    ts.robject({ from, codex: codexSettingsSchema }, { additionalProperties: false }),
    ts.robject({ from, pi: piSettingsSchema }, { additionalProperties: false }),
  ]);
}

export type ExprAgentSession = { '@expr/agent_session': AgentSessionInput };
export type ExprAgentSessionOperator = {
  '@expr/agent_session': AgentSessionDriver | AgentSessionInput;
};

export const exprAgentSessionSchema: Definition<ExprAgentSession> = workflowsDocument.def(
  'ExprAgentSession',
  ts.robject({ '@expr/agent_session': agentSessionInputSchema() }, { additionalProperties: false }),
);

export const exprAgentSessionOperatorSchema: Definition<ExprAgentSessionOperator> =
  workflowsDocument.def(
    'ExprAgentSessionOperator',
    ts.robject(
      { '@expr/agent_session': ts.oneOf([agentSessionDriverSchema, agentSessionInputSchema()]) },
      { additionalProperties: false },
    ),
  );

/** Returns the source, the driver ID, and the driver's settings of a standalone input. */
export function normalizeAgentSessionInput(input: AgentSessionInput): {
  from: EffectSource;
  driver: AgentSessionDriverId;
  settings: AgentSessionSettings<CodexSessionEffort>;
} {
  const [from, driver]: [EffectSource, AgentSessionDriver] = Array.isArray(input)
    ? input
    : [input.from, input];
  if ('claude_code' in driver) {
    return { from, driver: 'claude_code', settings: driver.claude_code };
  }
  if ('codex' in driver) {
    return { from, driver: 'codex', settings: driver.codex };
  }
  return { from, driver: 'pi', settings: driver.pi };
}
