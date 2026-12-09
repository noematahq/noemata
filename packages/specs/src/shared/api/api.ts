import { oats } from '@noemata/tinyschema/oats';
import { ContextSpec } from './internal/auth/context.ts';
import { LoginSpec } from './internal/auth/login.ts';
import { LogoutSpec } from './internal/auth/logout.ts';
import { CurrentUserSpec } from './internal/auth/current_user.ts';

import { AgentSpecs } from './agent/agent_specs.ts';
import type { CommandPaths } from './commands/command_specs.ts';
import { DBSpecs } from './db/db_specs.ts';
import { DeploymentSpecs } from './deployment/deployment_specs.ts';
import { OTLPSpecs } from './otlp/otlp_specs.ts';
import { SecretSpecs } from './secrets/secret_specs.ts';
import { WorkingDirectorySpecs } from './working_directory/working_directory_specs.ts';

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- only its type is used, as `APISpec`
const api = oats.object({
  info: oats.info({
    title: 'OpenAPI docs for the Noemata API',
    version: '1.0',
  }),
  paths: oats.paths({
    '/internal/auth/login': LoginSpec,
    '/internal/auth/logout': LogoutSpec,
    '/internal/auth/context': ContextSpec,
    '/internal/auth/current_user': CurrentUserSpec,
    ...DBSpecs,
    ...WorkingDirectorySpecs,
    ...DeploymentSpecs,
    ...AgentSpecs,
    ...OTLPSpecs,
    ...SecretSpecs,
  }),
});

/**
 * The API operations, including the path family for command routes registered
 * from the server's command registry.
 */
export type APISpec = Omit<typeof api, 'paths'> & { paths: (typeof api)['paths'] & CommandPaths };

export { LoginSpec, LogoutSpec, ContextSpec, CurrentUserSpec };
