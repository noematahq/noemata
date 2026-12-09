import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { GantryOrigins } from '../config/gantry_config.ts';

/** Runtime state written by `up`, for later commands to reach the products. */
export interface GantryState {
  origins: GantryOrigins;
  updatedAtMs: number;
}

function stateFile(configPath: string): string {
  return path.join(path.dirname(configPath), '.gantry', 'state.json');
}

export function writeState(configPath: string, state: GantryState): string {
  const file = stateFile(configPath);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(state, null, 2));
  return file;
}

export function readState(configPath: string): GantryState | null {
  const file = stateFile(configPath);
  if (!existsSync(file)) {
    return null;
  }
  return JSON.parse(readFileSync(file, 'utf8')) as GantryState;
}
