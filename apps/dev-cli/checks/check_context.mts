import path from 'node:path';
import { ServerLoggerProvider } from '@noemata/telemetry/server';

export const rootDir = path.resolve(import.meta.dirname, '../../..');
const binDir = path.join(rootDir, 'node_modules', '.bin');
/** Omits `NOEMATA_AGENT_SESSION_ID` so check and test child commands stay out of the agent panel. */
const { NOEMATA_AGENT_SESSION_ID: _agentSession, ...inherited } = process.env;
const env = { ...inherited, PATH: `${binDir}:${process.env.PATH}` };

export const execOpts = { stdio: 'inherit' as const, env, cwd: rootDir };
export const logger = new ServerLoggerProvider().get();
